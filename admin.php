<?php
/* admin.php — tiny viewer for page-guard's admin reports.
 *
 * Reads pageguard-reports.json (written by report.php) and shows one row
 * per error fingerprint: what the bug is, how many distinct browsers
 * reported it, which pages it was seen on, and whether it is escalated
 * (the admin already knows). Each escalated row has a "re-request /
 * بررسی دوباره" button: it clears the escalation and resets the send
 * counter, so the next client check un-mutes the fingerprint and the
 * report cycle can start again.
 *
 * SECURITY: restrict access to this file — put it behind your site's
 * existing admin login, an .htaccess password, or an IP allowlist.
 * Anyone who can open it can see the report log and re-request bugs.
 * (That is the one-line warning; the check itself is up to you, because
 * every site protects its admin area differently.)
 */

define('PG_LOG_FILE', __DIR__ . '/pageguard-reports.json');

header('Content-Type: text/html; charset=utf-8');

function h($s) {
    return htmlspecialchars((string) $s, ENT_QUOTES, 'UTF-8');
}
function fmt_time($ms) {
    if (!$ms) return '—';
    return date('Y-m-d H:i:s', (int) ($ms / 1000));
}

function pg_read_log() {
    if (!file_exists(PG_LOG_FILE)) return array();
    $raw = file_get_contents(PG_LOG_FILE);
    $data = json_decode($raw, true);
    return is_array($data) ? $data : array();
}

function pg_write_log($entries) {
    $h = fopen(PG_LOG_FILE, 'c+');
    if ($h === false) return false;
    flock($h, LOCK_EX);
    ftruncate($h, 0);
    rewind($h);
    fwrite($h, json_encode($entries, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE));
    fflush($h);
    flock($h, LOCK_UN);
    fclose($h);
    return true;
}

/* --- Handle the "re-request" action (POST, then redirect) ------------- */
$notice = '';
if ($_SERVER['REQUEST_METHOD'] === 'POST' && isset($_POST['action']) && $_POST['action'] === 're-request') {
    $fp = isset($_POST['fp']) ? trim($_POST['fp']) : '';
    if (preg_match('/^[0-9a-f]{1,64}$/', $fp)) {
        $entries = pg_read_log();
        $found = false;
        foreach ($entries as &$e) {
            if (isset($e['fingerprint']) && $e['fingerprint'] === $fp) {
                $e['escalated'] = false;
                $e['escalatedAt'] = null;
                $e['sends'] = 0; /* fresh cycle: needs 5 new distinct sends to escalate again */
                $e['reRequestedAt'] = (int) (microtime(true) * 1000);
                $found = true;
                break;
            }
        }
        unset($e);
        if ($found && pg_write_log($entries)) {
            $notice = 'Fingerprint ' . $fp . ' re-requested — clients will report it again.';
        } else {
            $notice = 'Could not re-request ' . $fp . '.';
        }
    }
    /* Redirect so a refresh does not repeat the action. */
    header('Location: ' . strtok($_SERVER['REQUEST_URI'], '?') . '?notice=' . urlencode($notice));
    exit;
}
if (isset($_GET['notice'])) $notice = $_GET['notice'];

$entries = pg_read_log();
/* Escalated first, then most recently seen. */
usort($entries, function ($a, $b) {
    $ea = !empty($a['escalated']) ? 1 : 0;
    $eb = !empty($b['escalated']) ? 1 : 0;
    if ($ea !== $eb) return $eb - $ea;
    return ((int) ($b['lastSeen'] ?? 0)) - ((int) ($a['lastSeen'] ?? 0));
});
$totalSends = 0;
$escalatedCount = 0;
foreach ($entries as $e) {
    $totalSends += (int) ($e['sends'] ?? 0);
    if (!empty($e['escalated'])) $escalatedCount++;
}
?>
<!DOCTYPE html>
<html lang="fa" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>page-guard — گزارش‌های ادمین</title>
<style>
  body { font-family: system-ui, Tahoma, sans-serif; margin: 0; background: #f8fafc; color: #111; }
  header { background: #111; color: #fff; padding: 16px 20px; }
  header h1 { margin: 0; font-size: 20px; }
  header p { margin: 6px 0 0; opacity: .8; font-size: 13px; }
  main { padding: 20px; max-width: 1100px; margin: 0 auto; }
  .notice { background: #dcfce7; border: 1px solid #86efac; color: #166534; padding: 10px 14px; border-radius: 8px; margin-bottom: 16px; }
  .stats { display: flex; gap: 12px; flex-wrap: wrap; margin-bottom: 16px; }
  .stat { background: #fff; border: 1px solid #e5e7eb; border-radius: 10px; padding: 12px 16px; }
  .stat b { font-size: 22px; display: block; }
  .stat span { font-size: 12px; color: #555; }
  table { width: 100%; border-collapse: collapse; background: #fff; font-size: 13px; }
  th, td { border: 1px solid #e5e7eb; padding: 8px 10px; text-align: right; vertical-align: top; }
  th { background: #f1f5f9; }
  code { font-size: 12px; direction: ltr; display: inline-block; }
  .badge { display: inline-block; padding: 2px 8px; border-radius: 20px; font-size: 12px; font-weight: 700; }
  .badge-esc { background: #fee2e2; color: #991b1b; }
  .badge-open { background: #dbeafe; color: #1e40af; }
  .msg { max-width: 340px; word-break: break-word; }
  .pages { max-width: 220px; word-break: break-all; font-size: 12px; }
  button { background: #16a34a; color: #fff; border: 0; border-radius: 8px; padding: 6px 12px; cursor: pointer; font: inherit; }
  button:hover { background: #15803d; }
  .empty { background: #fff; border: 1px solid #e5e7eb; border-radius: 10px; padding: 24px; text-align: center; color: #16a34a; font-weight: 700; }
  footer { padding: 0 20px 20px; font-size: 12px; color: #666; max-width: 1100px; margin: 0 auto; }
</style>
</head>
<body>
<header>
  <h1>page-guard — گزارش‌های ادمین</h1>
  <p>خطاهای پرتکرار صفحه‌ها — فقط خطاهایی که حداقل ۳ بار دیده شده‌اند و از ۵ مرورگر مختلف گزارش شده‌اند اینجا می‌رسند.</p>
</header>
<main>
  <?php if ($notice !== ''): ?><div class="notice"><?php echo h($notice); ?></div><?php endif; ?>

  <div class="stats">
    <div class="stat"><b><?php echo count($entries); ?></b><span>خطای یکتا</span></div>
    <div class="stat"><b><?php echo $escalatedCount; ?></b><span>اسکلیت‌شده (ادمین خبر دارد)</span></div>
    <div class="stat"><b><?php echo $totalSends; ?></b><span>گزارش دریافتی (این چرخه)</span></div>
  </div>

  <?php if (!$entries): ?>
    <div class="empty">هنوز گزارشی نرسیده است — همه‌چیز تمیز است، یا هنوز هیچ خطایی ۵ بار گزارش نشده.</div>
  <?php else: ?>
  <div style="overflow-x:auto">
  <table>
    <thead>
      <tr>
        <th>وضعیت</th>
        <th>خطا</th>
        <th>پیام</th>
        <th>صفحه‌ها</th>
        <th>گزارش‌ها</th>
        <th>اولین / آخرین دیده‌شدن</th>
        <th></th>
      </tr>
    </thead>
    <tbody>
    <?php foreach ($entries as $e): ?>
      <tr>
        <td>
          <?php if (!empty($e['escalated'])): ?>
            <span class="badge badge-esc">اسکلیت‌شده</span><br>
            <small><?php echo h(fmt_time($e['escalatedAt'] ?? 0)); ?></small>
          <?php else: ?>
            <span class="badge badge-open">باز</span>
          <?php endif; ?>
        </td>
        <td><code><?php echo h($e['pack'] ?? ''); ?>/<?php echo h($e['rule'] ?? ''); ?></code><br>
            <small><code><?php echo h($e['fingerprint'] ?? ''); ?></code></small></td>
        <td class="msg"><?php echo h($e['message'] ?? ''); ?><br>
            <small><code><?php echo h($e['selector'] ?? ''); ?></code></small></td>
        <td class="pages">
          <?php
            $pages = isset($e['pages']) && is_array($e['pages']) ? $e['pages'] : array();
            if (!$pages && !empty($e['page'])) $pages = array($e['page']);
            foreach (array_slice($pages, 0, 3) as $p) echo h($p) . '<br>';
            if (count($pages) > 3) echo '<small>+' . (count($pages) - 3) . ' more</small>';
          ?>
        </td>
        <td><b><?php echo (int) ($e['sends'] ?? 0); ?></b><br>
            <small>دیده‌شده: <?php echo (int) ($e['seenCount'] ?? 0); ?> بار</small></td>
        <td><small><?php echo h(fmt_time($e['firstSeen'] ?? 0)); ?><br><?php echo h(fmt_time($e['lastSeen'] ?? 0)); ?></small></td>
        <td>
          <?php if (!empty($e['escalated'])): ?>
          <form method="post" style="margin:0">
            <input type="hidden" name="action" value="re-request">
            <input type="hidden" name="fp" value="<?php echo h($e['fingerprint'] ?? ''); ?>">
            <button type="submit">بررسی دوباره</button>
          </form>
          <?php endif; ?>
        </td>
      </tr>
    <?php endforeach; ?>
    </tbody>
  </table>
  </div>
  <?php endif; ?>
</main>
<footer>
  «بررسی دوباره» یعنی: این خطا دیگر اسکلیت‌شده نیست و مرورگرها دوباره آن را گزارش می‌کنند تا ۵ گزارش جدید برسد.
  دسترسی به این صفحه را محدود کنید (لاگین ادمین سایت، .htaccess یا محدودیت IP) — هر کسی که آن را باز کند می‌تواند گزارش‌ها را ببیند.
</footer>
</body>
</html>
