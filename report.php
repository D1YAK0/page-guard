<?php
/* report.php — the server side of page-guard's admin reporting.
 *
 * Companion to page-guard.js v1.0.0 (optional: the library works fully
 * without it; reporting is OFF unless the page sets reportUrl).
 *
 * What it does:
 *   POST {version, page, fingerprint, pack, rule, message, selector,
 *         seenCount, firstSeen, lastSeen, score, sentAt}
 *     -> appends/updates one entry per fingerprint in
 *        pageguard-reports.json (file locking, no database, no extensions).
 *        Each POST counts as one distinct send. When a fingerprint
 *        reaches 5 distinct sends it becomes ESCALATED (the admin is
 *        assumed to know about it) and is added to the muted list.
 *     <- {"ok": true, "muted": ["fp1", ...]}  (all escalated fingerprints)
 *   GET ?check=fp1,fp2
 *     <- {"muted": [...]}  (only the requested fingerprints that are escalated)
 *
 * The client checks first and never POSTs a muted fingerprint, so a busy
 * site produces at most ~5 POSTs per persistent bug, ever — until the
 * admin re-requests it from admin.php.
 *
 * SECURITY NOTE: this endpoint is public by design — any visitor's browser
 * POSTs to it. It stores only error fingerprints (pack/rule/message/
 * selector/page/counts), never personal data. Keep report.php + the JSON
 * log on the same origin as the site if you can; if abuse becomes a
 * problem, put a rate limit or a shared-secret check in front of it.
 * admin.php (the viewer) MUST be restricted — see its header comment.
 */

define('PG_LOG_FILE', __DIR__ . '/pageguard-reports.json');
define('PG_MAX_ENTRIES', 1000);   /* oldest entries are dropped first */
define('PG_ESCALATE_AFTER', 5);   /* distinct sends before escalation */
define('PG_MAX_BODY', 8192);      /* max POST body, bytes */
define('PG_MAX_PAGES_PER_FP', 20); /* distinct page URLs kept per fingerprint */

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function pg_json_out($data, $code = 200) {
    http_response_code($code);
    header('Content-Type: application/json; charset=utf-8');
    header('Access-Control-Allow-Origin: *');
    header('Access-Control-Allow-Methods: GET, POST, OPTIONS');
    header('Access-Control-Allow-Headers: Content-Type');
    echo json_encode($data, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
    exit;
}

/* Read the log under a shared lock; returns [handle, entries]. */
function pg_log_open() {
    $h = fopen(PG_LOG_FILE, 'c+');
    if ($h === false) return array(null, array());
    flock($h, LOCK_EX);
    $raw = stream_get_contents($h);
    $entries = array();
    if ($raw !== '' && $raw !== false) {
        $decoded = json_decode($raw, true);
        if (is_array($decoded)) $entries = $decoded;
    }
    return array($h, $entries);
}

/* Write the entries back and release the lock. */
function pg_log_close($h, $entries) {
    if ($h === null) return;
    ftruncate($h, 0);
    rewind($h);
    fwrite($h, json_encode($entries, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE));
    fflush($h);
    flock($h, LOCK_UN);
    fclose($h);
}

function pg_escalated_fps($entries) {
    $out = array();
    foreach ($entries as $e) {
        if (!empty($e['escalated'])) $out[] = $e['fingerprint'];
    }
    return $out;
}

function pg_clean_str($v, $max) {
    if (!is_string($v)) return '';
    $v = trim($v);
    if (strlen($v) > $max) $v = substr($v, 0, $max);
    return $v;
}

function pg_clean_int($v, $min, $max, $fallback) {
    if (!is_numeric($v)) return $fallback;
    $i = (int) $v;
    if ($i < $min) $i = $min;
    if ($i > $max) $i = $max;
    return $i;
}

/* Optional Telegram forward hook. Disabled by default: the bot token must
 * NEVER be hardcoded here. To enable, set the PG_TELEGRAM_BOT_TOKEN and
 * PG_TELEGRAM_CHAT_ID environment variables on the server and uncomment
 * the call in the escalation block below.
 *
 *   $msg = "page-guard: " . $entry['pack'] . "/" . $entry['rule'] .
 *          " on " . $entry['page'] . " (" . $entry['sends'] . " reports)";
 *   @file_get_contents("https://api.telegram.org/bot" . getenv('PG_TELEGRAM_BOT_TOKEN') .
 *       "/sendMessage?" . http_build_query(array(
 *           'chat_id' => getenv('PG_TELEGRAM_CHAT_ID'), 'text' => $msg)));
 */
function pg_maybe_forward_to_telegram($entry) {
    /* Disabled — see the comment above. */
    return;
}

/* ------------------------------------------------------------------ */
/* Request handling                                                    */
/* ------------------------------------------------------------------ */

/* CORS preflight (the client sends text/plain, so no preflight happens
 * in practice — this is only for other clients). */
if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') {
    pg_json_out(array('ok' => true));
}

if ($_SERVER['REQUEST_METHOD'] === 'GET') {
    $check = isset($_GET['check']) ? $_GET['check'] : '';
    $wanted = array();
    if (is_string($check) && $check !== '') {
        foreach (explode(',', $check) as $fp) {
            $fp = trim($fp);
            if (preg_match('/^[0-9a-f]{1,64}$/', $fp)) $wanted[] = $fp;
        }
    }
    list($h, $entries) = pg_log_open();
    $muted = pg_escalated_fps($entries);
    if ($h !== null) { flock($h, LOCK_UN); fclose($h); }
    if ($wanted) {
        $muted = array_values(array_intersect($muted, $wanted));
    }
    pg_json_out(array('muted' => $muted));
}

if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    pg_json_out(array('error' => 'method not allowed'), 405);
}

/* --- POST: validate the payload ------------------------------------ */
$body = file_get_contents('php://input');
if ($body === false || strlen($body) > PG_MAX_BODY) {
    pg_json_out(array('error' => 'body too large or unreadable'), 400);
}
$data = json_decode($body, true);
if (!is_array($data)) {
    pg_json_out(array('error' => 'invalid JSON'), 400);
}

$fp = pg_clean_str(isset($data['fingerprint']) ? $data['fingerprint'] : '', 64);
if (!preg_match('/^[0-9a-f]{1,64}$/', $fp)) {
    pg_json_out(array('error' => 'invalid fingerprint'), 400);
}
$pack     = pg_clean_str(isset($data['pack']) ? $data['pack'] : '', 64);
$rule     = pg_clean_str(isset($data['rule']) ? $data['rule'] : '', 64);
$message  = pg_clean_str(isset($data['message']) ? $data['message'] : '', 500);
$selector = pg_clean_str(isset($data['selector']) ? $data['selector'] : '', 500);
$page     = pg_clean_str(isset($data['page']) ? $data['page'] : '', 2000);
if ($pack === '' || $rule === '' || $message === '' ||
    ($page !== '' && strpos($page, 'http') !== 0)) {
    pg_json_out(array('error' => 'missing or invalid fields'), 400);
}
$seenCount = pg_clean_int(isset($data['seenCount']) ? $data['seenCount'] : 1, 1, 100000, 1);
$firstSeen = pg_clean_int(isset($data['firstSeen']) ? $data['firstSeen'] : 0, 0, 4102444800000, 0);
$lastSeen  = pg_clean_int(isset($data['lastSeen']) ? $data['lastSeen'] : 0, 0, 4102444800000, 0);
$nowMs = (int) (microtime(true) * 1000);

/* --- Append / update under lock ------------------------------------ */
list($h, $entries) = pg_log_open();

$idx = -1;
foreach ($entries as $i => $e) {
    if (isset($e['fingerprint']) && $e['fingerprint'] === $fp) { $idx = $i; break; }
}

if ($idx === -1) {
    /* New fingerprint: make room first (oldest non-escalated out). */
    if (count($entries) >= PG_MAX_ENTRIES) {
        $oldest = -1; $oldestFirst = PHP_INT_MAX;
        foreach ($entries as $i => $e) {
            if (!empty($e['escalated'])) continue;
            $fs = isset($e['firstSeen']) ? (int) $e['firstSeen'] : 0;
            if ($fs < $oldestFirst) { $oldestFirst = $fs; $oldest = $i; }
        }
        if ($oldest === -1) { /* all escalated: drop the oldest overall */
            $oldest = 0; $oldestFirst = PHP_INT_MAX;
            foreach ($entries as $i => $e) {
                $fs = isset($e['firstSeen']) ? (int) $e['firstSeen'] : 0;
                if ($fs < $oldestFirst) { $oldestFirst = $fs; $oldest = $i; }
            }
        }
        if ($oldest !== -1) array_splice($entries, $oldest, 1);
    }
    $entries[] = array(
        'fingerprint' => $fp,
        'pack'        => $pack,
        'rule'        => $rule,
        'message'     => $message,
        'selector'    => $selector,
        'page'        => $page,
        'pages'       => $page !== '' ? array($page) : array(),
        'seenCount'   => $seenCount,
        'firstSeen'   => $firstSeen ? $firstSeen : $nowMs,
        'lastSeen'    => $lastSeen ? $lastSeen : $nowMs,
        'receivedAt'  => $nowMs,
        'sends'       => 1,
        'escalated'   => false,
        'escalatedAt' => null,
        'escalations' => 0,
        'reRequestedAt' => null,
    );
    $idx = count($entries) - 1;
} else {
    $e = &$entries[$idx];
    $e['sends'] = (isset($e['sends']) ? (int) $e['sends'] : 0) + 1;
    if ($seenCount > (isset($e['seenCount']) ? (int) $e['seenCount'] : 0)) {
        $e['seenCount'] = $seenCount;
    }
    if ($firstSeen && (!$e['firstSeen'] || $firstSeen < $e['firstSeen'])) {
        $e['firstSeen'] = $firstSeen;
    }
    if ($lastSeen && $lastSeen > (isset($e['lastSeen']) ? (int) $e['lastSeen'] : 0)) {
        $e['lastSeen'] = $lastSeen;
    }
    $e['receivedAt'] = $nowMs;
    if ($page !== '' && !in_array($page, $e['pages'], true)) {
        $e['pages'][] = $page;
        if (count($e['pages']) > PG_MAX_PAGES_PER_FP) {
            $e['pages'] = array_slice($e['pages'], -PG_MAX_PAGES_PER_FP);
        }
    }
    unset($e);
}

$entry = &$entries[$idx];
if (!$entry['escalated'] && $entry['sends'] >= PG_ESCALATE_AFTER) {
    $entry['escalated'] = true;
    $entry['escalatedAt'] = $nowMs;
    $entry['escalations'] = (isset($entry['escalations']) ? (int) $entry['escalations'] : 0) + 1;
    pg_maybe_forward_to_telegram($entry); /* disabled by default — see above */
}
unset($entry);

pg_log_close($h, $entries);
pg_json_out(array('ok' => true, 'muted' => pg_escalated_fps($entries)));
