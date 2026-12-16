<?php
// SPDX-License-Identifier: Apache-2.0
/**
 * parity.php — does the packaged (desktop / browser edition) app page carry what the website's page carries?
 *
 *   CADCRAFT_SITE=<site> php parity.php <slug> <build> <packed-page.html>
 *
 * The website is the master. This renders its page for the same app and build (app-shell.inc) and compares the things that
 * decide how the app looks and behaves: the <body> classes, the shell's scripts and stylesheets (and the stylesheets' order),
 * the cc-* data blocks, the Settings dialog's switches, the interface layouts and the page's PARTS (FX.901: the About dialog and the first-time
 * tour card, by the hooks their scripts find them with). Anything the website has and the packaged
 * page lacks fails (exit 1), unless it is listed in $siteOnly below WITH the reason. suite.mjs runs it for every app.
 */
declare(strict_types=1);

$site = getenv('CADCRAFT_SITE') ?: '';
[$slug, $build, $file] = array_slice($argv, 1) + [null, null, null];
if ($site === '' || !$slug || !$build || !$file || !is_file($file)) { fwrite(STDERR, "usage: CADCRAFT_SITE=<site> php parity.php <slug> <build> <packed-page.html>\n"); exit(2); }

/** What only the website has, on purpose. A new line here is a decision: say why. */
$siteOnly = [
    'script' => [
        'app-lang-packs.js' => 'the edition loads languages through app-lang-boot.js',
        'app-time.js'       => 'counts time in the website\'s app pages for the website account',
        'app-teamwork.js'   => 'team features need the website session',
    ],
    'data' => [
        'cc-app-time' => 'as app-time.js',
        'cc-teamwork' => 'as app-teamwork.js',
        'cc-pen'      => 'a website .env switch (PEN_SHARED), lab only',
    ],
    'body' => [], 'style' => [], 'dialog' => [], 'layout' => [],
    'part' => [
        'about:data-about-excerpt'      => 'the model excerpt goes to the website\'s intake (RevitShare, a website .env setting); an edition has no such server',
        'about:data-about-excerpt-view' => 'as data-about-excerpt',
    ],
];

$_SERVER += ['REQUEST_METHOD' => 'GET', 'HTTP_HOST' => 'getcadcraft.com', 'HTTPS' => 'on', 'REMOTE_ADDR' => '127.0.0.1'];
$_SERVER['HTTP_USER_AGENT'] = 'studio-parity';
$areaKey = $build === 'dev' ? 'lab' : 'app';   // Catalog::AREAS: app = /use
$_SERVER['REQUEST_URI'] = "/$areaKey/$slug";
$_GET = ['slug' => $slug];
define('CC_NO_SESSION', true);
require $site . '/public_html/core/bootstrap.php';
$app = Catalog::app($slug);
$__area = Catalog::area($areaKey);
$__build = AppBuilds::resolve($slug, $areaKey, $build === 'dev' ? null : $build);
if (!$app || !$__area || !$__build) { fwrite(STDERR, "parity: the site has no $build build of $slug\n"); exit(2); }
ob_start();
require AppBuilds::element($__build, 'app-shell');   // the page frame, from the folder this build's page parts are read from (docs/ELEMENTS-TRACKER.md, T6)
$web = (string)ob_get_clean();
$packed = (string)file_get_contents($file);

function facts(string $html): array
{
    preg_match('/<body[^>]*\bclass="([^"]*)"/', $html, $b);
    // Locked releases 2026-12-09: a released page reads its shared files from assets/releases/<version>/scripts/ and styles/css/ (the
    // lock); that prefix is allowed too (0.14's first suite pack found the check blind without it, 2026-12-11).
    // Unification 2026-12-08: the website's page now names its shared scripts and stylesheets in the tree (a dev build: assets/scripts/,
    // assets/styles/css/) or in the held copy (a release: assets/js_TMPUSE/, assets/TMPUSE/css/); the packed page keeps assets/js/ and
    // assets/css/. All three count as the same file by name. Before this line knew the new folders it found NOTHING on the website's page
    // and passed with nothing to compare, so the check below now also refuses an empty list.
    preg_match_all('#<script\b[^>]*\bsrc="[^"]*?assets/(?:releases/[0-9][0-9.]*/)?(?:js|scripts|js_TMPUSE)/(?:[^"?]*/)?([a-z0-9-]+\.js)(?:\?[^"]*)?"#', $html, $js);
    preg_match_all('#<link\b[^>]*\bhref="[^"]*?assets/(?:releases/[0-9][0-9.]*/)?(?:css|styles/css|TMPUSE/css)/([a-z0-9-]+\.css)(?:\?[^"]*)?"#', $html, $css);
    preg_match_all('#<script type="application/json" id="(cc-[a-z0-9-]+)"#', $html, $data);
    preg_match('#<dialog\b[^>]*\bdata-app-settings\b[^>]*>#', $html, $dlg);
    preg_match_all('/\sdata-[a-z0-9-]+/', $dlg[0] ?? '', $attrs);
    // FX.901 page parts: the hooks (data-about…, data-newhere…) inside the About dialog and the tour card, and the two elements themselves.
    $parts = [];
    if (preg_match('#<dialog\b[^>]*\bdata-about\b[^>]*>(.*?)</dialog>#s', $html, $ab)) {
        $parts[] = 'about-dialog';
        preg_match_all('/\sdata-(?:about|shell-about)[a-z0-9-]*/', $ab[0], $h);
        foreach ($h[0] as $x) $parts[] = 'about:' . trim($x);
    }
    if (preg_match('#<aside\b[^>]*\bdata-newhere\b[^>]*>(.*?)</aside>#s', $html, $nh)) {
        $parts[] = 'tour-card';
        preg_match_all('/\sdata-newhere[a-z0-9-]*/', $nh[0], $h);
        foreach ($h[0] as $x) $parts[] = 'tour:' . trim($x);
    }
    if (strpos($html, 'data-newhere-ring') !== false) $parts[] = 'tour-ring';
    $layouts = [];
    if (preg_match('#<script type="application/json" id="cc-workspace">(.*?)</script>#s', $html, $w)) $layouts = json_decode($w[1], true)['layouts'] ?? [];
    return ['body' => preg_split('/\s+/', trim($b[1] ?? '')) ?: [], 'script' => $js[1], 'style' => $css[1], 'data' => $data[1], 'dialog' => array_map('trim', $attrs[0]), 'layout' => $layouts, 'part' => array_values(array_unique($parts))];
}

$a = facts($web);
$p = facts($packed);
$bad = [];
// a guard that finds nothing to compare must not pass (2026-12-08: it did, quietly, after the shared folders moved)
foreach (['script', 'style'] as $__k) if (!$a[$__k]) $bad[] = "the website's page shows no $__k this check can read: the check is blind, fix its patterns";
foreach ($a as $kind => $list) {
    foreach (array_unique(array_diff($list, $p[$kind])) as $item) {
        if (!isset($siteOnly[$kind][$item])) $bad[] = "$kind missing: $item";
    }
}
// the same stylesheets in another order can win different rules
$shared = array_values(array_intersect($a['style'], $p['style']));
$mine = array_values(array_intersect($p['style'], $a['style']));
if ($shared !== $mine) $bad[] = 'stylesheet order differs: website ' . implode(' ', $shared) . ' | packaged ' . implode(' ', $mine);

if ($bad) { echo "parity $slug $build: " . count($bad) . " difference(s)\n  " . implode("\n  ", $bad) . "\n"; exit(1); }
echo "parity $slug $build: the packaged page carries what the website's page carries\n";
