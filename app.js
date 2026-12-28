"use strict";
// 株マーケット: stock-data(非公開)の data/*.json を読み、4つのタブに表示する
// チャートは stock-data の「charts」の枝にあり、タップしたときにその項目の分だけ読む

const REPO = "dinasta7788/stock-data";
const FILES = ["morning", "evening", "calendar"];
// 開発用の PC で試すときは、隣の stock-data フォルダのデータを直接読む(公開のリポジトリにはデータを置かない)
const LOCAL = ["localhost", "127.0.0.1"].includes(location.hostname);
const SINYOU_URL = "https://nikkei225jp.com/data/sinyou.php";

const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* 保存できない環境では何もしない */ } },
  del(k) { try { localStorage.removeItem(k); } catch { /* 同上 */ } },
};

const state = {
  data: {},
  loadErrors: [],
  lastLoad: 0,
  tab: null,
  ui: { kind: "すべて", mover: "値上がり率", top30: "代金", candle: "連続陽線", sectorSort: "前日比", sectorsAll: false, flowAll: false, upMiss: false, maCand: false, more: {},
        jiaiP: "90日", jiaiHide: {} },
};

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// ---------- 数字の表示 ----------
function isNum(v) { return typeof v === "number" && isFinite(v); }
function fmt(v, digits) {
  if (!isNum(v)) return "—";
  const d = digits ?? (Math.abs(v) < 10 ? 3 : 2);
  return v.toLocaleString("ja-JP", { maximumFractionDigits: d, minimumFractionDigits: digits ?? 0 });
}
function signed(v, d = 2, unit = "") { return isNum(v) ? (v > 0 ? "+" : "") + fmt(v, d) + unit : "—"; }
function cls(v) { return isNum(v) ? (v > 0 ? "up" : v < 0 ? "down" : "") : ""; }
function chg(v, d = 2, unit = "%") { return `<span class="chg ${cls(v)}">${signed(v, d, unit)}</span>`; }
function amount(v) {
  // 増減の値(円・ポイント)。小さい値は小数2けた、それ以外は1けたまで
  if (!isNum(v)) return "—";
  return (v > 0 ? "+" : "") + v.toLocaleString("ja-JP", { maximumFractionDigits: Math.abs(v) < 10 ? 2 : 1 });
}
function chg2(rate, amt) {
  // 前日比: 上に %、下に増減の値
  return `<span class="chg2 ${cls(rate ?? amt)}"><span>${signed(rate, 2, "%")}</span><span class="amt">${amount(amt)}</span></span>`;
}
function oku(v) {
  // 億円の数字を「6兆5,236億円」のように表示する
  if (!isNum(v)) return "—";
  const sign = v < 0 ? "-" : "";
  const a = Math.abs(Math.round(v));
  if (a < 10000) return `${sign}${a.toLocaleString("ja-JP")}億円`;
  const cho = Math.floor(a / 10000), rest = a % 10000;
  return `${sign}${cho}兆${rest ? rest.toLocaleString("ja-JP") + "億" : ""}円`;
}
const WEEK = "日月火水木金土";
function dayLabel(iso) {
  const d = new Date(iso + "T00:00:00+09:00");
  return `${d.getMonth() + 1}月${d.getDate()}日(${WEEK[d.getDay()]})`;
}
function md(iso) { return `${Number(iso.slice(5, 7))}/${Number(iso.slice(8, 10))}`; }
function noYear(text) { return String(text ?? "").replace(/\d{4}-(\d{2})-(\d{2})/g, (_, m, d) => `${Number(m)}/${Number(d)}`); }
function todayIso() {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Tokyo" }).format(new Date());
}
function jstHour() {
  return Number(new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Tokyo", hour: "numeric", hourCycle: "h23" }).format(new Date()));
}
function hoursSince(stamp) {
  if (!stamp) return Infinity;
  return (Date.now() - new Date(stamp.replace(" ", "T") + ":00+09:00").getTime()) / 3.6e6;
}

// ---------- データの読み込み ----------
function apiHeaders(token) {
  return { Accept: "application/vnd.github.raw+json", Authorization: `Bearer ${token}`, "X-GitHub-Api-Version": "2022-11-28" };
}

async function fetchFile(name) {
  if (LOCAL) {
    const dir = new URLSearchParams(location.search).get("dir") || "data";   // ?dir=data_local_test で試しのデータを読む
    const r = await fetch(`../stock-data/${encodeURIComponent(dir)}/${name}.json?t=${Date.now()}`, { cache: "no-store" });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
  }
  const token = store.get("token");
  if (!token) throw new Error("鍵が未設定です");
  const headers = apiHeaders(token);
  const cached = store.get(`data:${name}`);
  const etag = store.get(`etag:${name}`);
  if (cached && etag) headers["If-None-Match"] = etag;   // 前回から変わっていなければ本体を受け取らない
  const r = await fetch(`https://api.github.com/repos/${REPO}/contents/data/${name}.json`, { headers, cache: "no-store" });
  if (r.status === 304 && cached) return JSON.parse(cached);
  if (r.status === 401) throw new Error("鍵が正しくないか、期限が切れています");
  if (r.status === 403 || r.status === 404) throw new Error("データを読めません(鍵の権限を確認してください)");
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const text = await r.text();
  store.set(`data:${name}`, text);
  const e = r.headers.get("ETag");
  if (e) store.set(`etag:${name}`, e);
  return JSON.parse(text);
}

function loadCached() {
  for (const name of FILES) {
    const t = store.get(`data:${name}`);
    if (t) { try { state.data[name] = JSON.parse(t); } catch { /* 壊れていれば無視 */ } }
  }
}

async function loadAll() {
  $("#reload").disabled = true;
  const errors = [];
  await Promise.all(FILES.map(async (name) => {
    try {
      state.data[name] = await fetchFile(name);
    } catch (e) {
      errors.push({ name, message: e.message || String(e) });
    }
  }));
  state.loadErrors = errors;
  state.lastLoad = Date.now();
  chartCache.clear();   // データが新しくなったら、チャートも読み直す
  $("#reload").disabled = false;
  render();
}

// ---------- お知らせ欄 ----------
const FILE_LABEL = { morning: "朝のデータ", evening: "夜のデータ", calendar: "予定のデータ" };

function renderNotices() {
  const list = [];
  const { morning, evening, calendar } = state.data;
  const noToken = state.loadErrors.some((e) => e.message === "鍵が未設定です");
  if (noToken) {
    list.push({ error: true, text: "データを読む鍵が未設定です。右上の ⚙ から設定してください。" });
  } else {
    for (const e of state.loadErrors) {
      const has = !!state.data[e.name];
      list.push({ error: true, text: `${FILE_LABEL[e.name]}を読み込めませんでした(${e.message})。${has ? "前回のデータを表示しています。" : ""}` });
    }
  }
  // 決算買い: 9日目の夜(次の営業日が売る日)に「〇月〇日の大引けで売却」を一番上に出す
  for (const x of evening?.明日の売り_決算 || []) {
    const [, mo, da] = String(x.売る日).split("-").map(Number);
    list.push({ sell: true, text: `${x.コード} ${x.銘柄名}　${mo}月${da}日の大引けで売却` });
  }
  // 75日線タッチ: 次の営業日が売る日の保有(マクロが買った株)
  for (const x of evening?.["75日線タッチ"]?.明日売る || []) {
    const [, mo, da] = String(x.売る日).split("-").map(Number);
    list.push({ sell: true, text: `${x.コード} ${x.銘柄名}　${mo}月${da}日の大引けで売却(75日線)` });
  }
  // 下で買う: 次の営業日が売る日の保有(指値に届かなければ大引けで売る)
  for (const x of evening?.下で買う?.明日売る || []) {
    const [, mo, da] = String(evening.下で買う.買う日).split("-").map(Number);
    list.push({ sell: true, text: `${x.コード} ${x.銘柄名}　${mo}月${da}日の大引けまでに売却(下で買う・${String(x.手法) === "5" ? "A" : "B"})` });
  }
  // 朝・夜のデータが今日の分になっていなければ、その場で収集を動かすボタンを出す
  const stale = staleMode();
  if (stale) list.push({ run: stale, text: `${MODE_LABEL[stale]}のデータがまだ今日の分になっていません。` });
  for (const t of calendar?.お知らせ || []) list.push({ text: t });
  for (const [label, d] of [["朝", morning], ["夜", evening]]) {
    const errs = d?.エラー || [];
    if (errs.length) list.push({ error: true, text: `${label}の収集で取得できなかった項目: ${errs.map((x) => x.項目).join("、")}` });
    if (d && hoursSince(d.更新) > 96) list.push({ text: `${label}のデータが ${d.更新} から更新されていません。` });
  }
  const box = $("#notices");
  box.hidden = list.length === 0;
  list.sort((a, b) => (b.sell ? 1 : 0) - (a.sell ? 1 : 0));   // 売却の知らせを一番上に
  box.innerHTML = list.map((n) => `<div class="notice${n.error ? " error" : ""}${n.sell ? " sell" : ""}">${esc(n.text)}`
    + (n.run ? `<button class="run-btn" data-run="${n.run}"${run.busy ? " disabled" : ""}>今すぐ${MODE_LABEL[n.run]}の収集を動かす</button><div class="run-msg muted small">${esc(run.msg)}</div>` : "")
    + `</div>`).join("");
}

// ---------- データ収集を今すぐ動かす(stock-data の GitHub Actions「データ収集」を手で起動) ----------
//   鍵は「データを読む鍵」と同じ。GitHub でその鍵に stock-data の Actions: Read and write を足しておく
const WORKFLOW = "collect.yml";
const MODE_LABEL = { morning: "朝", evening: "夜" };
const run = { busy: false, msg: "", last: null };

function runHeaders(token) {
  return { Accept: "application/vnd.github+json", Authorization: `Bearer ${token}`, "X-GitHub-Api-Version": "2022-11-28" };
}

// 平日で、朝(7〜15時)・夜(19時以降)のデータが今日の分でなければ "morning" / "evening"。祝日にも出るが、押しても収集側が何もせず終わる
function staleMode() {
  if (LOCAL) return null;
  const wd = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Tokyo", weekday: "short" }).format(new Date());
  if (wd === "Sat" || wd === "Sun") return null;
  const h = jstHour(), today = todayIso();
  const { morning, evening } = state.data;
  if (h >= 19 && evening && evening.対象日 !== today) return "evening";
  if (h >= 7 && h < 15 && morning && !String(morning.更新 || "").startsWith(today)) return "morning";
  return null;
}

async function latestRun(token) {
  const r = await fetch(`https://api.github.com/repos/${REPO}/actions/workflows/${WORKFLOW}/runs?per_page=1`, { headers: runHeaders(token), cache: "no-store" });
  if (r.status === 401) throw new Error("鍵が正しくないか、期限が切れています");
  if (r.status === 403 || r.status === 404) throw new Error("鍵に Actions の権限がありません");
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return (await r.json()).workflow_runs?.[0] || null;
}

function runText(x) {
  if (!x) return "収集の記録がまだありません。";
  const t = new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date(x.created_at));
  const how = x.event === "schedule" ? "予約" : "手動";
  const st = x.status === "completed" ? (x.conclusion === "success" ? "完了" : `失敗(${x.conclusion})`)
    : x.status === "in_progress" ? "実行中" : "順番待ち";
  return `最後の収集: ${t} 開始(${how})・${st}`;
}

function showRun() {
  document.querySelectorAll(".run-msg").forEach((el) => { el.textContent = run.msg; });
  document.querySelectorAll("[data-run]").forEach((b) => { b.disabled = run.busy; });
}

async function refreshRun() {
  const token = store.get("token");
  if (!token || LOCAL) return;
  try { run.last = await latestRun(token); run.msg = runText(run.last); } catch (e) { run.msg = `収集の状態を読めません(${e.message || e})`; }
  showRun();
}

async function startRun(mode) {
  if (run.busy) return;
  const token = store.get("token");
  if (!token) { alert("データを読む鍵が未設定です。右上の ⚙ から設定してください。"); return; }
  run.busy = true;
  run.msg = `${MODE_LABEL[mode]}の収集を頼んでいます…`;
  showRun();
  try {
    try { run.last = await latestRun(token); } catch { run.last = null; }   // 状態が読めなくても起動は試す
    if (run.last && run.last.status !== "completed"
      && !confirm(`いま別の収集が${run.last.status === "in_progress" ? "実行中" : "順番待ち"}です。それでも${MODE_LABEL[mode]}の収集を動かしますか？`)) {
      run.msg = runText(run.last);
      return;
    }
    const r = await fetch(`https://api.github.com/repos/${REPO}/actions/workflows/${WORKFLOW}/dispatches`, {
      method: "POST",
      headers: { ...runHeaders(token), "Content-Type": "application/json" },
      body: JSON.stringify({ ref: "main", inputs: { mode } }),
    });
    if (r.status === 204) {
      run.msg = `${MODE_LABEL[mode]}の収集を始めました。終わるまで${mode === "evening" ? "20〜30" : "5〜10"}分ほどかかります。終わったら ↻ で読み直してください。`;
      setTimeout(refreshRun, 10000);
    } else if (r.status === 401) {
      run.msg = "動かせませんでした(鍵が正しくないか、期限が切れています)";
    } else if (r.status === 403 || r.status === 404) {
      run.msg = "動かせませんでした(鍵に stock-data の「Actions: Read and write」の権限がありません)";
    } else {
      run.msg = `動かせませんでした(HTTP ${r.status})`;
    }
  } catch (e) {
    run.msg = `動かせませんでした(${e.message || e})`;
  } finally {
    run.busy = false;
    showRun();
  }
}

// ---------- 部品 ----------
function card(title, body, sub = "") {
  return `<div class="card"><h2>${esc(title)}${sub ? `<span class="sub">${esc(sub)}</span>` : ""}</h2>${body}</div>`;
}
// タップでチャートを開く印。path は charts の枝の中の場所(拡張子なし)
function tapAttr(path, title, extra = "") {
  return path ? ` data-chart="${esc(path)}" data-title="${esc(title)}"${extra}` : "";
}
function stockTap(code, name, months = 12, extra = "") {
  // extra: チャートの画面に渡す追加の印(data-badge="貸借" など)
  return tapAttr(`s/${code}`, `${code} ${name}`, ` data-kind="stock" data-months="${months}"${extra}`);
}
function quoteRows(list) {
  if (!list?.length) return `<div class="empty">データがありません</div>`;
  return list.map((q) => {
    // 夜間: 日経先物(シカゴ)の前日16時 → 今朝6時の変化。前日比の左に並べる
    const night = q.夜間 ? chg2(q.夜間.変化率, q.夜間.変化) : "";
    return `<div class="row${q.グラフ ? " tap" : ""}"${tapAttr(q.グラフ, q.名前)}><span class="name">${esc(q.名前)}</span><span class="val">${fmt(q.値)}</span>${night}${chg2(q.前日比率, q.前日比)}</div>`;
  }).join("");
}
function nightNote(list) {
  const q = (list || []).find((x) => x.夜間);
  return q ? `<p class="muted small">${esc(q.名前)}は、値の右が「${esc(q.夜間.起点)} → ${esc(q.夜間.終点)}」の変化(日本時間)、いちばん右が前日比。</p>` : "";
}
function stockName(code, name) {
  return `<span class="code">${esc(code)}</span>${esc(name)}`;
}
function chips(key, options, current) {
  return `<div class="chips">${options.map((o) => `<button class="chip${o === current ? " on" : ""}" data-chip="${esc(key)}" data-value="${esc(o)}">${esc(o)}</button>`).join("")}</div>`;
}
function moreButton(key, shown, total) {
  if (total <= shown) return "";
  return `<button class="more" data-more="${esc(key)}">すべて表示(${total}件)</button>`;
}
function limited(key, list, n) {
  return state.ui.more[key] ? list : list.slice(0, n);
}

// ---------- 朝タブ ----------
function renderMorning() {
  const m = state.data.morning;
  if (!m) return `<div class="card empty">朝のデータがまだありません。</div>`;
  const rates = m.金利 || {};
  const t10 = rates.米10年債, ts = rates["米国債(米財務省)"];
  const rateRows = [
    t10 && `<div class="row${t10.グラフ ? " tap" : ""}"${tapAttr(t10.グラフ, "米10年債利回り(%)")}><span class="name">米10年債利回り</span><span class="val">${fmt(t10.値, 3)}%</span>${chg(t10.前日比, 3, "")}</div>`,
    ts && `<div class="row${ts.米2年債?.グラフ ? " tap" : ""}"${tapAttr(ts.米2年債?.グラフ, "米2年債利回り(%)")}><span class="name">米2年債利回り <span class="muted small">${esc(md(ts.日付))}</span></span><span class="val">${fmt(ts.米2年債?.利回り, 2)}%</span>${chg(ts.米2年債?.前日差, 2, "")}</div>`,
  ].filter(Boolean).join("");

  const today = (m.今日の予定 || []).map((e) => `<div class="event${e.重要 ? " important" : ""}"><span class="time">${esc(e.時刻 || "")}</span><span class="what">${esc(e.内容)}</span></div>`).join("")
    || `<div class="empty">今日の予定はありません</div>`;

  const k = m.決算発表 || { 一覧: [] };
  const kList = limited("kessan", k.一覧, 10).map((x) => `<div class="row tap"${stockTap(x.コード, x.会社名)}><span class="name">${stockName(x.コード, x.会社名)}</span><span class="val muted small">${isNum(x["20日平均売買代金_億円"]) ? `${fmt(x["20日平均売買代金_億円"], 0)}億 ` : ""}${esc(x.市場 || "")} ${esc(x.種別 || "")}</span></div>`).join("");
  const kTitle = `決算発表 ${k.社数 ?? 0}社${isNum(k.全社数) ? `(全${k.全社数}社中)` : ""}`;
  const kNote = k.条件 ? `<p class="muted small">${esc(k.条件)}の銘柄だけ。右の数字は20日平均の売買代金。</p>` : "";

  return [
    card("寄り付きの目安", quoteRows(m.寄り付きの目安)),
    card("米国市場", quoteRows(m.米国市場) + nightNote(m.米国市場)),
    card("金利", rateRows || `<div class="empty">データがありません</div>`, "前日差はポイント"),
    card("商品", quoteRows(m.商品)),
    card("米国の注目株", quoteRows(m.米国の注目株)),
    card("今日の予定", today),
    card(kTitle, kNote + (kList || `<div class="empty">予定はありません</div>`) + moreButton("kessan", 10, k.一覧.length), k.日付 ? dayLabel(k.日付) : ""),
  ].join("");
}

// ---------- 夜タブ ----------
function stat(label, value, extra = "", graph = null) {
  return `<div class="stat${graph ? " tap" : ""}"${tapAttr(graph, label)}><div class="label">${esc(label)}</div><div class="num ${extra}">${value}</div></div>`;
}

// 明日の空売り銘柄: 翌朝の寄りが5日目の実体の中心より上〜終値以下なら、寄りで空売りして大引けで買い戻す
function shortHtml(s) {
  if (!s) return `<div class="empty">次の夜の収集から表示されます。</div>`;
  const p = (v) => (isNum(v) ? v.toLocaleString("ja-JP", { maximumFractionDigits: 1 }) : "—");
  const up = (v) => (isNum(v) ? Math.ceil(v).toLocaleString("ja-JP") : "—");   // 損切りの逆指値は小数点以下を切り上げる
  const list = s.一覧.map((x) => `<div class="item">
      <div class="item-head"><span class="tap stock-name"${stockTap(x.コード, x.銘柄名, 6, `${x.貸借 ? ' data-badge="貸借"' : ""} data-mid="1"`)}>${stockName(x.コード, x.銘柄名)}</span><span class="val">終値 ${p(x.終値)}</span></div>
      <div class="item-title">寄りが <b>${p(x.実体の中心)} より上 〜 ${p(x.終値)} 以下</b> なら空売り</div>
      <div class="item-title">損切り(寄り値+${fmt(s.損切り率, 0)}%) <b class="up">${up(x.損切り_中心)} 〜 ${up(x.損切り_終値)}円</b></div>
      <div class="item-title muted small">5日で${signed(x["5日間上昇率"], 1, "%")}・出来高${fmt(x.出来高倍率, 1)}倍・上ひげ${fmt(x.上ひげ率, 1)}%・20日平均${fmt(x["20日平均売買代金_億円"], 0)}億${x.貸借 === null ? "・貸借は未確認" : ""}</div>
    </div>`).join("");
  return (list || `<div class="empty">該当なし</div>`)
    + `<p class="muted small">寄りが範囲の外なら見送り。損切りは寄り値×${(1 + s.損切り率 / 100).toFixed(2)}の逆指値で、左は中心付近で寄ったとき、右は終値で寄ったときの値段。損切りしなければ大引けで買い戻す。夜間の先物は気にしない。地合い(地合いグラフの「75日線より上」の割合、前の営業日)が80%以上の朝は空売りしない。</p>`
    + `<p class="muted small">条件: ${esc(s.条件)}。</p>`;
}

// 明日の空売り銘柄 その2: 翌朝の寄りが最新日の高値の1%以上上なら、寄りで空売りして大引けで買い戻す
function gapHtml(g) {
  if (!g) return `<div class="empty">次の夜の収集から表示されます。</div>`;
  const p = (v) => (isNum(v) ? v.toLocaleString("ja-JP", { maximumFractionDigits: 1 }) : "—");
  const up = (v) => (isNum(v) ? Math.ceil(v).toLocaleString("ja-JP") : "—");
  const list = g.一覧.map((x) => `<div class="item">
      <div class="item-head"><span class="tap stock-name"${stockTap(x.コード, x.銘柄名, 6, x.貸借 ? ' data-badge="貸借"' : "")}>${stockName(x.コード, x.銘柄名)}</span><span class="val">終値 ${p(x.終値)}</span></div>
      <div class="item-title">寄りが <b>${up(x.売りの基準)} 以上</b> なら空売り</div>
      <div class="item-title">損切り(寄り値+${fmt(g.損切り率, 0)}%) <b class="up">${up(x.損切り_基準)}円〜</b></div>
      <div class="item-title muted small"><span class="down">陰線${fmt(x.連続日数, 0)}日目</span>・5日線${signed(x["5日線乖離"], 1, "%")}・高値${p(x.高値)}・20日平均${fmt(x["20日平均売買代金_億円"], 0)}億${x.貸借 === null ? "・貸借は未確認" : ""}</div>
    </div>`).join("");
  // 浅い押し(5日線からの下げが小さい)は空売りしない。次の日の値動きだけ記録している
  const shallow = (g.浅い押しで見送り || []).map((x) => `${stockName(x.コード, x.銘柄名)}(5日線${signed(x["5日線乖離"], 1, "%")})`).join("、");
  return (list || `<div class="empty">該当なし</div>`)
    + (shallow ? `<p class="muted small">浅い押しで見送り(成績の記録だけ): ${shallow}</p>` : "")
    + `<p class="muted small">寄りが最新日の高値×${(1 + g.上乗せ率 / 100).toFixed(2)}より下なら見送り。損切りは寄り値×${(1 + g.損切り率 / 100).toFixed(2)}の逆指値(めったにない急騰の保険)で、表示は基準ちょうどで寄ったときの値段。損切りしなければ大引けで買い戻す。夜間の先物は気にしない。</p>`
    + `<p class="muted small">条件: ${esc(g.条件)}。</p>`;
}

// 明日の買い候補(決算後急落): 次の営業日の寄りで買い、10営業日目の大引けで売る。損切りは寄り値-15%の逆指値
function buyHtml(b) {
  if (!b) return `<div class="empty">次の夜の収集から表示されます。</div>`;
  const p = (v) => (isNum(v) ? v.toLocaleString("ja-JP", { maximumFractionDigits: 1 }) : "—");
  const dn = (v) => (isNum(v) ? Math.floor(v).toLocaleString("ja-JP") : "—");   // 損切りの逆指値は小数点以下を切り捨てる
  const rate = (1 - b.損切り率 / 100).toFixed(2);
  const list = b.一覧.map((x) => {
    const r = x.修正 || {};
    const rev = r.判定 === "下方修正"
      ? (isNum(r.前回) && isNum(r.今回)
        ? `通期予想を下方修正(${fmt(r.前回, 0)} → ${fmt(r.今回, 0)}百万円、${signed(r.変化率, 1, "%")})`
        : `通期予想を下方修正${r.根拠 ? `(${esc(r.根拠)})` : ""}`)
      : `<span class="up">要確認</span>: ${esc(r.根拠 || "")}。決算短信で通期予想が下がったか確かめてから買う`;
    const check = r.判定 !== "下方修正" ? ` <span class="tag up">要確認</span>` : "";
    return `<div class="item">
      <div class="item-head"><span><span class="tap stock-name"${stockTap(x.コード, x.銘柄名, 6, x.貸借 ? ' data-badge="貸借"' : "")}>${stockName(x.コード, x.銘柄名)}</span>${check}</span><span class="val">終値 ${p(x.終値)}</span></div>
      <div class="item-title"><b>${md(b.買う日)}の寄りで買い → ${md(b.売る日)}の大引けで売る</b></div>
      <div class="item-title">損切り(寄り値−${fmt(b.損切り率, 0)}%) <b class="down">寄り値×${rate}</b> <span class="muted small">終値で寄ったら ${dn(x.損切り_終値で寄ったとき)}円</span></div>
      <div class="item-title small">${rev}${r.資料 ? ` <a href="${esc(r.資料)}" target="_blank" rel="noopener">資料</a>` : ""}</div>
      <div class="item-title muted small"><span class="down">${signed(x.反応, 1, "%")}</span>・出来高${fmt(x.出来高倍率, 1)}倍・引けの位置${fmt(x.引けの位置, 0)}%・1年の位置${fmt(x.高安の位置, 0)}%・20日平均${fmt(x["20日平均売買代金_億円"], 0)}億・決算 ${esc(md(x.決算.日付))} ${esc(x.決算.時刻)}</div>
    </div>`;
  }).join("");
  return (list || `<div class="empty">該当なし${isNum(b.急落した決算) ? `(-7%以下に急落した決算 ${b.急落した決算}件はどれも条件外)` : ""}</div>`)
    + `<p class="muted small">寄りで買い(成行)、損切りは寄り値×${rate}の逆指値。損切りしなければ買った日を1日目として${fmt(b.持つ日数, 0)}営業日目の大引けで売る。過去の検証(2022/1〜2026/10)では73回・勝率78%・平均+3.99%。</p>`
    + `<p class="muted small">条件: ${esc(b.条件)}。引けの位置 = その日の値幅の中の終値の位置(0%が安値)、1年の位置 = 発表前の終値の、1年の安値〜高値の中の位置。</p>`;
}

// 上方修正の先回り: 決算の20営業日前、15:25の株価が範囲内なら引けで買い(現物)、発表の翌営業日の引けで売る
function upHtml(u) {
  if (!u) return `<div class="empty">次の夜の収集から表示されます。</div>`;
  const yen = (v) => (isNum(v) ? v.toLocaleString("ja-JP", { maximumFractionDigits: 0 }) : "—");
  const annDay = (x) => `${md(x.発表日)}${x.発表日は推定 ? "(推定)" : ""}`;
  const list = u.一覧.map((x) => `<div class="item">
      <div class="item-head"><span class="tap stock-name"${stockTap(x.コード, x.銘柄名)}>${stockName(x.コード, x.銘柄名)}</span><span class="val">終値 ${yen(x.終値)}</span></div>
      <div class="item-title">15:25の株価が <b>${yen(x.下限)} 〜 ${yen(x.上限)}円</b> なら引けで買う</div>
      <div class="item-title">発表 ${annDay(x)}(${fmt(x.営業日前, 0)}営業日前) → <b>${md(x.売る日)}の引けで売る</b></div>
      <div class="item-title muted small">点数${signed(x.点数_終値, 0)}(終値で)・60日${signed(x["60日の騰落_終値"], 1, "%")}・上振れ${fmt(x.上振れ, 0)}%・20日平均${fmt(x["20日平均売買代金_億円"], 0)}億・${esc(x.次の決算)}</div>
    </div>`).join("");
  const hold = u.持っていれば.map((x) => `<div class="row tap"${stockTap(x.コード, x.銘柄名)}><span class="name">${stockName(x.コード, x.銘柄名)}</span><span class="val muted small">${md(x.買う日)}買い → 発表${md(x.発表日)} → <b>${md(x.売る日)}売り</b></span></div>`).join("");
  const plans = limited("upPlan", u.今後の予定, 8).map((x) => `<div class="row tap"${stockTap(x.コード, x.銘柄名)}><span class="name">${stockName(x.コード, x.銘柄名)}</span><span class="val muted small">${md(x.買う日)}判定・発表${annDay(x)}・今なら${yen(x.下限)}〜${yen(x.上限)}円</span></div>`).join("");
  const miss = state.ui.upMiss ? u.外れ.map((x) => `<div class="row"><span class="name">${stockName(x.コード, x.銘柄名)}</span><span class="val muted small">${esc(x.理由)}</span></div>`).join("") : "";
  return `<div class="sub-title">${md(u.判定日)}の${esc(u.判定時刻)}に判定</div>`
    + (list || `<div class="empty">該当なし</div>`)
    + (u.外れ.length ? `<button class="more" data-toggle="upMiss">${state.ui.upMiss ? "外れた銘柄を閉じる" : `条件に合わず外れた ${u.外れ.length}銘柄を見る`}</button>${miss}` : "")
    + (u.外れ_売買代金不足 ? `<p class="muted small">ほかに売買代金7億円未満で外れた ${fmt(u.外れ_売買代金不足, 0)}銘柄。</p>` : "")
    + `<div class="sub-title">買っていれば持っている銘柄</div>` + (hold || `<div class="empty">なし</div>`)
    + `<div class="sub-title">今後の予定(今の株価なら条件に合う銘柄)</div>` + (plans || `<div class="empty">なし</div>`)
    + moreButton("upPlan", 8, u.今後の予定.length)
    + `<p class="muted small">決算の${fmt(u.買う日の営業日前, 0)}営業日前の${esc(u.判定時刻)}の株価が範囲内なら、引け(引成)で現物を買い、発表の翌営業日の引けで売る。途中で下げても売らない。発表日が遅く決まったときは${fmt(u.遅いときの限度, 0)}営業日前まで買う。範囲は前日までのデータから計算(株価1,000〜3,000円・60日+5%以上・点数2点以上・その日+10%未満)。今後の予定の判定日は発表日から数えた目安。過去の検証(2022/10〜2026/8)では82件・市場比 平均+6.2%・勝率71%。</p>`
    + `<p class="muted small">条件: ${esc(u.条件)}。土台の一覧 ${esc(u.土台.作成日)}作成・${fmt(u.土台.社数, 0)}社(${esc(u.土台.決算データ)})。</p>`;
}

// 75日線タッチの買い: 15:25に判定して引けで現物を買い、20営業日後の引けで売る。買った・持っている銘柄は自動売買のマクロの記録
function maHtml(m) {
  if (!m) return `<div class="empty">次の夜の収集から表示されます。</div>`;
  const yen = (v) => (isNum(v) ? v.toLocaleString("ja-JP", { maximumFractionDigits: 1 }) : "—");
  const man = (v) => (isNum(v) ? `${v > 0 ? "+" : ""}${Math.round(v).toLocaleString("ja-JP")}円` : "—");
  const bought = m.今日買った.map((x) => `<div class="row tap"${stockTap(x.コード, x.銘柄名)}><span class="name">${stockName(x.コード, x.銘柄名)}</span><span class="val small">${fmt(x.株数, 0)}株 @${yen(x.買値)} → <b>${md(x.売る日)}売り</b></span></div>`).join("");
  const sold = m.今日売った.map((x) => `<div class="row tap"${stockTap(x.コード, x.銘柄名)}><span class="name">${stockName(x.コード, x.銘柄名)}</span><span class="val small">${yen(x.買値)} → ${yen(x.売値)} ${chg(x["損益率_pct"], 2)} <span class="${cls(x["損益_円"])}">${man(x["損益_円"])}</span></span></div>`).join("");
  const hold = m.保有.map((x) => `<div class="row tap"${stockTap(x.コード, x.銘柄名)}><span class="name">${stockName(x.コード, x.銘柄名)}</span><span class="val small">${md(x.買った日)}買い ${yen(x.買値)} → 終値${yen(x.終値)} ${chg(x.損益率, 2)} <span class="muted">${md(x.売る日)}売り</span></span></div>`).join("");
  const total = m.保有.reduce((s, x) => s + (isNum(x.損益_円) ? x.損益_円 : 0), 0);
  const cand = state.ui.maCand ? m.候補.map((x) => `<div class="row tap"${stockTap(x.コード, x.銘柄名)}><span class="name">${stockName(x.コード, x.銘柄名)}</span><span class="val muted small">安値${signed(x["75日線との差"], 1, "%")}・タッチの目安 ${yen(x.タッチの目安_下)}〜${yen(x.タッチの目安_上)}</span></div>`).join("") : "";
  return `<div class="sub-title">今日買った銘柄</div>` + (bought || `<div class="empty">なし</div>`)
    + (sold ? `<div class="sub-title">今日売った銘柄</div>` + sold : "")
    + `<div class="sub-title">持っている銘柄${m.保有.length ? `(${m.保有.length}銘柄・含み損益 <span class="${cls(total)}">${man(total)}</span>)` : ""}</div>` + (hold || `<div class="empty">なし</div>`)
    + `<div class="sub-title">${md(m.判定日)}の${esc(m.判定時刻)}に判定する候補 ${m.候補.length}銘柄</div>`
    + (m.候補.length ? `<button class="more" data-toggle="maCand">${state.ui.maCand ? "候補を閉じる" : "候補を見る(75日線に近い順)"}</button>${cand}` : `<div class="empty">なし</div>`)
    + (m.前に買ったので除外?.length ? `<p class="muted small">前に買ってから10営業日たっていないので外した: ${m.前に買ったので除外.map((x) => stockName(x.コード, x.銘柄名)).join("、")}</p>` : "")
    + `<p class="muted small">${md(m.判定日)}の${esc(m.判定時刻)}に、安値が75日線の±1%以内・実体の下端が75日線以上(ヒゲだけでタッチ)・下ヒゲが値幅の1/2以上・現在値6,000円以下なら、引け(引成)で現物を買い、${fmt(m.持つ営業日, 0)}営業日後の引けで売る(${md(m.判定日)}に買えば${md(m.売る日)}売り)。タッチの目安は、今日と同じ終値なら、の75日線の±1%。買った・持っている銘柄は自動売買の記録(${esc(m.保有の更新 || "まだなし")})。過去の検証(2022/8〜2026/11)では243回・20日後 平均+3.39%・中央値+3.00%・勝率63%。</p>`
    + `<p class="muted small">条件: ${esc(m.条件)}。</p>`;
}

// 下で買う(2026-12-28 追加): 窓上げ後の安値割れ×3日-10%×出来高細りの合図から、-5%(A)・-10%(B)の指値で買い、A は+5%・B は割った安値で売る
function shitaHtml(m) {
  if (!m) return `<div class="empty">次の夜の収集から表示されます。</div>`;
  const yen = (v) => (isNum(v) ? v.toLocaleString("ja-JP", { maximumFractionDigits: 1 }) : "—");
  const man = (v) => (isNum(v) ? `${v > 0 ? "+" : ""}${Math.round(v).toLocaleString("ja-JP")}円` : "—");
  const tag = (h) => (String(h) === "5" ? "A" : "B");
  const cap = (h) => m.手法?.[h]?.上限 ?? (String(h) === "5" ? 8 : 5);
  const owned = (h) => m.保有.filter((x) => String(x.手法) === String(h)).length;
  const candRows = (h) => (m.候補?.[h] || []).map((x) => `<div class="row tap two"${stockTap(x.コード, x.銘柄名)}><span class="name">${stockName(x.コード, x.銘柄名)}</span>`
    + `<span class="val small">指値<b>${yen(x.指値)}</b>円${x.売る値段 ? `→${yen(x.売る値段)}円で売り` : "→買値+5%で売り"} <span class="muted">前日終値${yen(x.前日終値)}(指値まで${signed((1 / x.近さ - 1) * 100, 1, "%")})・合図${md(x.合図の日)}・${md(x.指値の期限)}まで</span></span></div>`).join("");
  const bought = m.今日買った.map((x) => `<div class="row tap"${stockTap(x.コード, x.銘柄名)}><span class="name">${stockName(x.コード, x.銘柄名)} <span class="muted small">${tag(x.手法)}</span></span><span class="val small">${fmt(x.株数, 0)}株 @${yen(x.買値)} → ${yen(x.売る値段)}円で売り(${md(x.売る日)}まで)</span></div>`).join("");
  const sold = m.今日売った.map((x) => `<div class="row tap"${stockTap(x.コード, x.銘柄名)}><span class="name">${stockName(x.コード, x.銘柄名)} <span class="muted small">${tag(x.手法)}</span></span><span class="val small">${yen(x.買値)} → ${yen(x.売値)} ${chg(x["損益率_pct"], 2)} <span class="${cls(x["損益_円"])}">${man(x["損益_円"])}</span></span></div>`).join("");
  const hold = m.保有.map((x) => `<div class="row tap"${stockTap(x.コード, x.銘柄名)}><span class="name">${stockName(x.コード, x.銘柄名)} <span class="muted small">${tag(x.手法)}</span></span><span class="val small">${md(x.買った日)}買い ${yen(x.買値)} → 終値${yen(x.終値)} ${chg(x.損益率, 2)} <span class="muted">${yen(x.売る値段)}円で売り・${md(x.売る日)}の引けまで</span></span></div>`).join("");
  const total = m.保有.reduce((s, x) => s + (isNum(x.損益_円) ? x.損益_円 : 0), 0);
  const sig = m.今日の合図.map((x) => stockName(x.コード, x.銘柄名)).join("、");
  return `<div class="sub-title">${md(m.買う日)}の指値の買い A(-5%) ${(m.候補?.["5"] || []).length}銘柄(持ち株${owned("5")}・上限${cap("5")})</div>` + (candRows("5") || `<div class="empty">なし</div>`)
    + `<div class="sub-title">${md(m.買う日)}の指値の買い B(-10%) ${(m.候補?.["10"] || []).length}銘柄(持ち株${owned("10")}・上限${cap("10")})</div>` + (candRows("10") || `<div class="empty">なし</div>`)
    + `<div class="sub-title">今日買った銘柄</div>` + (bought || `<div class="empty">なし</div>`)
    + (sold ? `<div class="sub-title">今日売った銘柄</div>` + sold : "")
    + `<div class="sub-title">持っている銘柄${m.保有.length ? `(${m.保有.length}銘柄・含み損益 <span class="${cls(total)}">${man(total)}</span>)` : ""}</div>` + (hold || `<div class="empty">なし</div>`)
    + (sig ? `<p class="muted small">今日出た合図: ${sig}</p>` : "")
    + `<p class="muted small">候補は指値に近い順。持ち株と注文を合わせて A は${cap("5")}つ・B は${cap("10")}つまで、上から買う(マクロが確かめる)。同じ合図で A と B の両方に届いたら両方買う。2026/12/30 の朝から自動売買。買った・持っている銘柄は自動売買の記録(${esc(m.保有の更新 || "まだなし")})。過去の検証: A(-5%で買い→+5%で売り) 2022〜26年 259回 平均+2.66%(t5.2)・2010〜21年 455回 +3.53%(t3.9)、B(-10%で買い→割った安値で売り) 144回 +4.64%(t1.9)・225回 +5.37%(t2.4)。損切りなし。</p>`
    + `<p class="muted small">合図: ${esc(m.条件)}。買い方: ${esc(m.買い方)}。売り方: ${esc(m.売り方)}。</p>`;
}

// 日帰り空売り: 前日ストップ高×高値から30%以上下×6,000円以下を、翌朝の寄りが+2%以上(ストップ高でない)ならいちにち信用で売り、大引けで買い戻す(手で注文)
function nikkariHtml(m) {
  if (!m) return `<div class="empty">次の夜の収集から表示されます。</div>`;
  const yen = (v) => (isNum(v) ? v.toLocaleString("ja-JP", { maximumFractionDigits: 1 }) : "—");
  const cand = m.候補.map((x) => `<div class="row tap two"${stockTap(x.コード, x.銘柄名, 6, x.貸借 ? ' data-badge="貸借"' : "")}><span class="name">${stockName(x.コード, x.銘柄名)} <span class="muted small">${esc(x.市場 || "")}</span></span>`
    + `<span class="val small">寄り<b>${yen(x.売る値段)}</b>円以上で売り・S高${yen(x.ストップ高)}円の寄りは見送り <span class="muted">終値${yen(x.終値)} ${signed(x.前日比率, 1, "%")}・高値の${fmt(x.高値比 * 100, 0)}%・代金${fmt(x.売買代金_億円, 1)}億</span></span></div>`).join("");
  return `<div class="sub-title">${md(m.売る日)}の寄りで売る候補 ${m.候補.length}銘柄</div>` + (cand || `<div class="empty">なし</div>`)
    + `<p class="muted small">${md(m.売る日)}の朝、寄りが前日終値の+2%以上(上の値段以上)で、寄りがストップ高でないときだけ、楽天のいちにち信用で寄りに空売りし、その日の大引けで買い戻す。損切りなし。いちにち信用の在庫がなければ見送り。引けがストップ高で買い戻せなければ翌朝の寄りで強制決済(手数料2,200円)。過去の検証(引けストップ高は翌朝の寄りで買い戻した計算)は2011〜2026 895回 平均+2.89%(t5.7)、2022〜26年 383回 +3.32%(t4.7)。最悪は-75.89%。</p>`
    + `<p class="muted small">条件: ${esc(m.条件)}。売る値段は前日終値×1.02を値段の刻みに切り上げ。</p>`;
}

// 急騰回転の空売り: 急騰(+10%×出来高3倍×代金3億)で回転率40%以上×時価総額300億未満の貸借銘柄を、翌営業日の寄りで制度信用で空売りし、4営業日目の大引けで買い戻す(自動売買)
function kaitenHtml(m) {
  if (!m) return `<div class="empty">次の夜の収集から表示されます。</div>`;
  const yen = (v) => (isNum(v) ? v.toLocaleString("ja-JP", { maximumFractionDigits: 1 }) : "—");
  const line = (x, note) => `<div class="row tap two"${stockTap(x.コード, x.銘柄名)}><span class="name">${stockName(x.コード, x.銘柄名)} <span class="muted small">${esc(x.市場 || "")}</span></span>`
    + `<span class="val small">回転率<b>${fmt(x.回転率, 0)}%</b>・時価総額${fmt(x.時価総額_億円, 0)}億 <span class="muted">終値${yen(x.終値)} ${signed(x.前日比率, 1, "%")}・出来高${fmt(x.出来高倍率, 1)}倍・代金${fmt(x.売買代金_億円, 1)}億${note ? "・" + esc(note) : ""}</span></span></div>`;
  const cand = m.候補.map((x) => line(x, "")).join("");
  const other = (m.条件の一部だけ || []).map((x) => line(x, x.理由)).join("");
  return `<div class="sub-title">${md(m.空売りの日)}の寄りで空売りする候補 ${m.候補.length}銘柄</div>` + (cand || `<div class="empty">なし</div>`)
    + (other ? `<div class="sub-title">回転率・時価総額は合うが売らない銘柄</div>` + other : "")
    + (m.株数が分からない?.length ? `<p class="muted small">株数が分からず調べられなかった急騰: ${m.株数が分からない.map((x) => stockName(x.コード, x.銘柄名)).join("、")}</p>` : "")
    + `<p class="muted small">${md(m.空売りの日)}の寄りで成行の制度信用の空売り(自動売買)。9時の気配がストップ高・ストップ安なら取り消す。日証金の申込停止の銘柄は売らない(朝に確かめる)。空売りの日を1日目として${fmt(m.持つ営業日, 0)}営業日目の${md(m.買い戻す日)}の大引けで買い戻す(引けがストップ高で買い戻せなければ翌朝の寄り)。損切りなし。過去の検証(2022/1〜2026/12)は87回 平均+6.24%・中央値+6.16%・勝率76%・最悪-31.3%。</p>`
    + `<p class="muted small">条件: ${esc(m.条件)}。株数は発行済−自己株(EDINETの有価証券報告書など、${esc(m.株数の更新 || "—")}更新)。</p>`;
}

// 出来高水準の増加: 3営業日以上つづけて、出来高がその前の50営業日の平均の1.5倍以上(新しく3日目の銘柄が上)
function volLevelHtml(v) {
  if (!v) return `<div class="empty">次の夜の収集から表示されます。</div>`;
  const cols = [
    { label: "日数", html: (x) => `<span class="${x.連続日数 === 3 ? "up" : ""}">${fmt(x.連続日数, 0)}日${x.連続日数 === 3 ? " 新" : ""}</span>` },
    { label: "期間の騰落", html: (x) => chg(x.期間の騰落率, 1) },
    { label: "最新日", html: (x) => `${fmt(x.最新日の倍率, 1)}倍` },
    { label: "20日平均", html: (x) => `${fmt(x["20日平均売買代金_億円"], 0)}億` },
  ];
  const split = v.一覧.filter((x) => x.分割).map((x) => `${stockName(x.コード, x.銘柄名)}(${esc(x.分割)})`).join("、");
  const out = (v.除外 || []).map((x) => stockName(x.コード, x.銘柄名)).join("、");
  return stockTable(limited("vlevel", v.一覧, 20), cols, 6, (x) => (x.貸借 ? ' data-badge="貸借"' : ""))
    + moreButton("vlevel", 20, v.一覧.length)
    + (split ? `<p class="muted small">分割・併合あり(加味して判定): ${split}</p>` : "")
    + (out ? `<p class="muted small">分割の疑いで除外: ${out}</p>` : "")
    + `<p class="muted small">日数 = 出来高が基準の1.5倍以上で続いている営業日数(3日目は「新」)。期間の騰落 = 続き始める前の日の終値から最新日の終値まで。最新日 = 最新日の出来高 ÷ 基準。</p>`
    + `<p class="muted small">条件: ${esc(v.条件)}。</p>`;
}

// ---------- 地合いグラフ(夜タブの一番上) ----------
// PC の「地合いグラフ」と同じ中身。指数と市場ごとの等金額の指数を、選んだ期間の最初の日=100 として並べる。
// グラフを指でなぞると、その日の値を「読み取り」欄に出す
const JIAI_COLORS = ["--s1", "--s2", "--s3", "--s4", "--s5", "--s6", "--s7"];
const JIAI_PERIODS = ["90日", "1か月", "6か月", "1年", "3年", "全部"];
const JIAI_W = 360, JIAI_M = { l: 32, r: 8, t: 6, b: 18 };
let jiaiCtx = null;   // なぞったときに使う、描いたグラフの情報

function jiaiRange(dates, p) {
  const N = dates.length;
  if (p === "全部" || N < 3) return [0, N - 1];
  const f = new Date(todayIso() + "T00:00:00");
  if (p === "90日") f.setDate(f.getDate() - 90);
  else if (p === "1か月") f.setMonth(f.getMonth() - 1);
  else if (p === "6か月") f.setMonth(f.getMonth() - 6);
  else if (p === "1年") f.setFullYear(f.getFullYear() - 1);
  else if (p === "3年") f.setFullYear(f.getFullYear() - 3);
  const iso = `${f.getFullYear()}-${String(f.getMonth() + 1).padStart(2, "0")}-${String(f.getDate()).padStart(2, "0")}`;
  const s = dates.findIndex((d) => d >= iso);
  return [s < 0 ? N - 2 : Math.min(s, N - 2), N - 1];
}
function jiaiTicks(lo, hi, n) {
  const span = hi - lo || 1, raw = span / n, mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 2.5, 5, 10].map((k) => k * mag).find((k) => k >= raw);
  const out = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(+v.toFixed(6));
  return out;
}
function jiaiFrame(H, s, e, dates, yt, lo, hi, ref, dash) {
  const M = JIAI_M, pw = JIAI_W - M.l - M.r, ph = H - M.t - M.b;
  const x = (i) => M.l + (e === s ? 0 : (i - s) / (e - s) * pw);
  const y = (v) => M.t + (1 - (v - lo) / (hi - lo)) * ph;
  let h = "";
  for (const v of yt) h += `<line x1="${M.l}" x2="${JIAI_W - M.r}" y1="${y(v)}" y2="${y(v)}" style="stroke:var(--line)"/><text x="${M.l - 4}" y="${y(v) + 3.5}" text-anchor="end">${v}</text>`;
  if (ref != null) h += `<line x1="${M.l}" x2="${JIAI_W - M.r}" y1="${y(ref)}" y2="${y(ref)}" style="stroke:var(--jaxis);stroke-width:1.2"${dash ? ' stroke-dasharray="4 4"' : ""}/>`;
  h += `<line x1="${M.l}" x2="${JIAI_W - M.r}" y1="${M.t + ph}" y2="${M.t + ph}" style="stroke:var(--jaxis)"/>`;
  // 月の目盛り(期間が長いほど間引く)
  const months = Math.max(1, Math.round((e - s) / 21)), every = months > 30 ? 12 : months > 14 ? 3 : months > 7 ? 2 : 1;
  let prev = dates[s].slice(0, 7), lastX = -99;
  for (let i = s + 1; i <= e; i++) {
    const ym = dates[i].slice(0, 7);
    if (ym === prev) continue;
    prev = ym;
    const m = Number(ym.slice(5, 7));
    if ((m - 1) % every !== 0 || x(i) - lastX < 34) continue;
    lastX = x(i);
    const lab = every === 12 ? `${ym.slice(0, 4)}年` : m === 1 ? `${ym.slice(2, 4)}年1月` : `${m}月`;
    h += `<line x1="${x(i)}" x2="${x(i)}" y1="${M.t + ph}" y2="${M.t + ph + 3}" style="stroke:var(--jaxis)"/><text x="${x(i)}" y="${H - 5}" text-anchor="middle">${lab}</text>`;
  }
  return { x, y, h, ph, pw };
}
function jiaiPath(vals, s, e, x, y, base) {
  let d = "", pen = false;
  for (let i = s; i <= e; i++) {
    const v = vals[i];
    if (v == null) { pen = false; continue; }
    d += `${pen ? "L" : "M"}${x(i).toFixed(1)} ${y(base ? v / base * 100 : v).toFixed(1)}`;
    pen = true;
  }
  return d;
}
function jiaiHtml(g) {
  jiaiCtx = null;
  if (!g?.dates?.length) return `<div class="empty">次の夜の収集から表示されます。</div>`;
  const dates = g.dates, [s, e] = jiaiRange(dates, state.ui.jiaiP), hide = state.ui.jiaiHide;
  const pct = (v) => `${v >= 0 ? "+" : ""}${v.toFixed(1)}%`;
  const all = g.series.map((x, k) => {
    let b = null;
    for (let i = s; i <= e; i++) if (x.vals[i] != null) { b = x.vals[i]; break; }
    return { x, k, b };
  });
  const legend = `<div class="jlegend">${all.map((o) => {
    const last = o.x.vals[e], ch = o.b && last != null ? (last / o.b - 1) * 100 : null;
    return `<button class="jchip" data-jhide="${esc(o.x.key)}" aria-pressed="${!hide[o.x.key]}"><span class="sw" style="background:var(${JIAI_COLORS[o.k]})"></span>${esc(o.x.name)}<span class="v">${ch == null ? "" : pct(ch)}</span></button>`;
  }).join("")}</div>`;
  const vis = all.filter((o) => !hide[o.x.key] && o.b);
  // 上: 指数と等金額の指数(最初の日=100)
  let lo = 100, hi = 100;
  for (const o of vis) for (let i = s; i <= e; i++) { const v = o.x.vals[i]; if (v != null) { lo = Math.min(lo, v / o.b * 100); hi = Math.max(hi, v / o.b * 100); } }
  const pad = (hi - lo) * 0.06 || 1;
  lo -= pad; hi += pad;
  const H1 = 230, f1 = jiaiFrame(H1, s, e, dates, jiaiTicks(lo, hi, 5), lo, hi, 100, false);
  const main = f1.h + vis.map((o) => `<path d="${jiaiPath(o.x.vals, s, e, f1.x, f1.y, o.b)}" fill="none" style="stroke:var(${JIAI_COLORS[o.k]});stroke-width:1.8;stroke-linejoin:round;stroke-linecap:round"/>`).join("");
  // 中: 75日線より上の割合
  const H2 = 120, f2 = jiaiFrame(H2, s, e, dates, [0, 25, 50, 75, 100], 0, 100, 50, true);
  const ab = f2.h + `<path d="${jiaiPath(g.above75, s, e, f2.x, f2.y)}" fill="none" style="stroke:var(--jmark);stroke-width:1.8;stroke-linejoin:round"/>`;
  // (1年来の安値を付けた銘柄の数のグラフは、ユーザーの指示で出さない。2026-12-12)
  jiaiCtx = { g, s, e, vis, frames: { main: f1, ab: f2 } };
  const svg = (id, H, body, label) => `<svg data-jiai="${id}" viewBox="0 0 ${JIAI_W} ${H}" role="img" aria-label="${label}">${body}<g class="jh"></g></svg>`;
  return `<div class="jiai">`
    + chips("jiaiP", JIAI_PERIODS, state.ui.jiaiP)
    + `<p class="muted small">${md(dates[s])} を100として ${md(dates[e])} までの動き(${e - s}営業日)。凡例を押すと線を出し入れでき、数字はこの期間の騰落率。</p>`
    + legend
    + svg("main", H1, main, "指数と市場ごとの等金額の指数の折れ線グラフ")
    + `<div class="jread" id="jiai-read">${jiaiReadHtml(e)}</div>`
    + `<div class="jsub">75日線より上にある銘柄の割合(%)</div><p class="muted small">低いほど地合いが悪い(2022/10〜の月末では だいたい45〜65%)。破線は50%。</p>`
    + svg("ab", H2, ab, "75日線より上にある銘柄の割合")
    + `<p class="muted small">グラフを横になぞると、その日の値が上の読み取り欄に出ます。等金額 = その市場の銘柄(前日までの180日平均の売買代金1億円以上、対象${fmt(g.universe, 0)}銘柄)を毎日同じ金額ずつに持ち直した場合の動き。大型100 = プライムの売買代金上位100。TOPIX・日経平均・グロース250指数は連動するETF(1306・1321・2516)の値で代用。市場区分は今の区分。</p>`
    + `</div>`;
}
function jiaiReadHtml(i) {
  const c = jiaiCtx;
  if (!c) return "";
  const { g } = c;
  let h = `<div class="d">${g.dates[i].replaceAll("-", "/")}</div>`;
  for (const o of c.vis) {
    const v = o.x.vals[i];
    if (v == null) continue;
    const r = v / o.b * 100;
    h += `<div class="r"><span class="sw" style="background:var(${JIAI_COLORS[o.k]})"></span><span class="n">${esc(o.x.name)}</span><span class="val">${r.toFixed(1)}(<span class="${cls(r - 100)}">${r >= 100 ? "+" : ""}${(r - 100).toFixed(1)}%</span>)</span></div>`;
  }
  h += `<hr><div class="r"><span class="n">75日線より上の銘柄</span><span class="val">${fmt(g.above75[i], 1)}%</span></div>`;  return h;
}
function jiaiHover(i) {
  const c = jiaiCtx;
  if (!c) return;
  for (const svg of document.querySelectorAll("svg[data-jiai]")) {
    const id = svg.dataset.jiai, f = c.frames[id], xx = f.x(i).toFixed(1);
    let h = `<line x1="${xx}" x2="${xx}" y1="${JIAI_M.t}" y2="${JIAI_M.t + f.ph}" style="stroke:var(--muted)"/>`;
    if (id === "main") {
      for (const o of c.vis) {
        const v = o.x.vals[i];
        if (v != null) h += `<circle cx="${xx}" cy="${f.y(v / o.b * 100).toFixed(1)}" r="3.5" style="fill:var(${JIAI_COLORS[o.k]});stroke:var(--card);stroke-width:1.5"/>`;
      }
    } else if (id === "ab" && c.g.above75[i] != null) {
      h += `<circle cx="${xx}" cy="${f.y(c.g.above75[i]).toFixed(1)}" r="3.5" style="fill:var(--jmark);stroke:var(--card);stroke-width:1.5"/>`;
    }
    svg.querySelector(".jh").innerHTML = h;
  }
  const read = $("#jiai-read");
  if (read) read.innerHTML = jiaiReadHtml(i);
}
function jiaiPointer(ev) {
  const svg = ev.target.closest?.("svg[data-jiai]");
  if (!svg || !jiaiCtx) return;
  const c = jiaiCtx, r = svg.getBoundingClientRect();
  const px = (ev.clientX - r.left) / r.width * JIAI_W;
  const i = Math.round(c.s + (px - JIAI_M.l) / c.frames.main.pw * (c.e - c.s));
  jiaiHover(Math.max(c.s, Math.min(c.e, i)));
}
document.addEventListener("pointerdown", jiaiPointer);
document.addEventListener("pointermove", jiaiPointer);

function renderEvening() {
  const e = state.data.evening;
  if (!e) return `<div class="card empty">夜のデータがまだありません。</div>`;
  const s = e.商況, g = e.地合い, sh = e.空売り;
  const gg = g?.グラフ || {};
  const idx = [...(e.指数 || [])];
  if (s?.TOPIX) {
    const t = s.TOPIX, prev = isNum(t.値) && isNum(t.前日比率) ? t.値 / (1 + t.前日比率 / 100) : null;
    idx.splice(1, 0, { 名前: "TOPIX", 値: t.値, 前日比率: t.前日比率, 前日比: isNum(prev) ? t.値 - prev : null, グラフ: e.TOPIXのグラフ });
  }

  let breadth = `<div class="empty">データがありません</div>`;
  if (s || g) {
    const t = s?.東証全体 || {};
    breadth = `<div class="stats">
        ${stat("値上がり", fmt(t.値上がり, 0), "up", gg.値上がり値下がり)}${stat("値下がり", fmt(t.値下がり, 0), "down", gg.値上がり値下がり)}${stat("変わらず", fmt(t.変わらず, 0))}
        ${stat("騰落レシオ25日", g ? fmt(g.騰落レシオ25日, 1) + "%" : "—", "", gg.騰落レシオ)}
        ${stat("新高値", g ? fmt(g.新高値銘柄数, 0) : "—", "up")}${stat("新安値", g ? fmt(g.新安値銘柄数, 0) : "—", "down")}
        ${stat("売買代金", t.売買代金_億円 != null ? fmt(t.売買代金_億円 / 10000, 2) + "兆円" : "—", "", gg.売買代金)}
        ${stat("空売り比率", sh ? fmt(sh.空売り比率, 1) + "%" : "—")}
      </div>`;
    if (s?.市場別) {
      breadth += `<table class="table" style="margin-top:10px"><tr><th>市場</th><th>値上がり</th><th>値下がり</th><th>変わらず</th><th>売買代金</th></tr>
        ${Object.entries(s.市場別).map(([k, v]) => `<tr><td>${esc(k)}</td><td class="up">${fmt(v.値上がり, 0)}</td><td class="down">${fmt(v.値下がり, 0)}</td><td>${fmt(v.変わらず, 0)}</td><td>${oku(v.売買代金_億円)}</td></tr>`).join("")}
      </table>`;
    }
    if (s?.日付 && s.日付 !== e.対象日) breadth += `<p class="muted small">商況プリントは ${esc(s.日付)} 分です。</p>`;
  }

  // 33業種の騰落率(前日比・10日前比・20日前比)。業種をタップすると、売買代金の多い10銘柄とグラフ
  let sectorHtml = `<div class="empty">データがありません</div>`;
  if (s?.業種?.length) {
    const field = { 前日比: "前日比率", "10日前比": "10日前比", "20日前比": "20日前比" }[state.ui.sectorSort];
    const sorted = [...s.業種].sort((a, b) => (b[field] ?? -Infinity) - (a[field] ?? -Infinity));
    const show = state.ui.sectorsAll ? sorted : [...sorted.slice(0, 5), null, ...sorted.slice(-5)];
    const method = e.業種の比較方法 && e.業種の比較方法 !== "公式"
      ? `<p class="muted small">10日前比・20日前比は${esc(e.業種の比較方法)}。各銘柄の値動きを売買代金の重みで平均した値で、公式の指数と少しずれます。</p>` : "";
    sectorHtml = chips("sectorSort", ["前日比", "10日前比", "20日前比"], state.ui.sectorSort)
      + `<div class="scroll-x"><table class="table"><tr><th>業種</th><th>前日比</th><th>10日前比</th><th>20日前比</th></tr>
        ${show.map((x) => x ? `<tr class="tap"${tapAttr(`m/業種/${x.業種}`, x.業種, ' data-kind="sector"')}><td>${esc(x.業種)}</td><td>${chg(x.前日比率)}</td><td>${chg(x["10日前比"])}</td><td>${chg(x["20日前比"])}</td></tr>`
          : `<tr><td colspan="4" class="muted small">…</td></tr>`).join("")}
      </table></div>` + method
      + `<button class="more" data-toggle="sectorsAll">${state.ui.sectorsAll ? "上位・下位だけ表示" : "33業種すべて見る"}</button>`;
  }

  // 資金が集まっている業種
  const flowDays = e.業種別資金流入?.[0]?.平均日数 ?? 5;
  let flowHtml = `<div class="empty">データがありません</div>`;
  if (e.業種別資金流入?.length) {
    const list = state.ui.flowAll ? e.業種別資金流入 : e.業種別資金流入.slice(0, 8);
    flowHtml = `<div class="scroll-x"><table class="table"><tr><th>業種</th><th>${flowDays}日平均</th><th>10日前比</th><th>20日前比</th></tr>
      ${list.map((x) => `<tr class="${x.詳細 ? "tap" : ""}"${tapAttr(x.詳細, x.業種, ' data-kind="sector"')}><td>${esc(x.業種)}</td><td>${oku(x.平均売買代金_億円 ?? x["5日平均売買代金_億円"])}</td><td>${chg(x["10日前比"], 0)}</td><td>${chg(x["20日前比"], 0)}</td></tr>`).join("")}
      </table></div><p class="muted small">直近${flowDays}営業日の売買代金の平均を、10営業日前・20営業日前の時点の${flowDays}日平均と比べた増減。業種をタップすると、売買代金の多い10銘柄が出ます。</p>
      <button class="more" data-toggle="flowAll">${state.ui.flowAll ? "上位だけ表示" : "33業種すべて見る"}</button>`;
  }

  // 連続陽線・連続陰線
  let candleHtml = `<div class="empty">データがありません</div>`;
  if (e.連続足) {
    const list = e.連続足[state.ui.candle] || [];
    const cols = [
      { label: "日数", html: (x) => `<span class="${state.ui.candle === "連続陽線" ? "up" : "down"}">${fmt(x.連続日数, 0)}日</span>` },
      { label: "終値", html: (x) => fmt(x.終値, 0) },
      { label: "前日比", html: (x) => chg2(x.前日比率, x.前日比) },
      { label: "代金", html: (x) => `${fmt(x.売買代金_億円, 1)}億` },
    ];
    candleHtml = chips("candle", ["連続陽線", "連続陰線"], state.ui.candle)
      + stockTable(limited("candle", list, 20), cols, 6, (x) => (x.貸借 ? ' data-badge="貸借"' : "")
        + (state.ui.candle === "連続陽線" && x.連続日数 === 5 ? ' data-mid="1"' : "")) + moreButton("candle", 20, list.length)
      + `<p class="muted small">終値が始値より高い(陽線)・安い(陰線)日が、最新日まで続いた日数。3日以上、その日の売買代金7億円以上。</p>`
      + (state.ui.candle === "連続陽線" ? `<p class="muted small">白抜きの銘柄: 5日連続陽線で、終値が180日の最高値、上ひげが終値の2%未満、貸借銘柄。</p>` : "");
  }

  // 年初来高値: その日に更新した銘柄を上昇率の高い順に100件、そこから20日平均の売買代金7億円以上
  let ytdHtml = `<div class="empty">データがありません</div>`;
  if (e.年初来高値) {
    const cols = [
      { label: "終値", html: (x) => fmt(x.終値, 0) },
      { label: "前日比", html: (x) => chg2(x.前日比率, x.前日比) },
      { label: "20日平均", html: (x) => `${fmt(x["20日平均売買代金_億円"], 0)}億` },
    ];
    ytdHtml = stockTable(limited("ytd", e.年初来高値, 20), cols) + moreButton("ytd", 20, e.年初来高値.length)
      + `<p class="muted small">その日に年初来高値を更新した銘柄を上昇率の高い順に100件とり、20日平均の売買代金が7億円以上の銘柄。</p>`;
  }

  // 週次の需給
  const w = e.週次 || {};
  const inv = w.投資部門別, mg = w.信用残;
  const weekly = `
    ${inv ? `<div class="row"><span class="name">海外投資家 <span class="muted small">${esc(noYear(inv.期間))}</span></span><span class="chg ${cls(inv.海外投資家_億円)}">${inv.海外投資家_億円 >= 0 ? "買い越し" : "売り越し"} ${oku(Math.abs(inv.海外投資家_億円))}</span></div>
            <div class="row"><span class="name">個人</span><span class="chg ${cls(inv.個人_億円)}">${inv.個人_億円 >= 0 ? "買い越し" : "売り越し"} ${oku(Math.abs(inv.個人_億円))}</span></div>` : ""}
    ${mg ? `<div class="row"><span class="name">信用買い残 <span class="muted small">${esc(mg.申込日)}申込</span></span><span class="val">${oku(mg.買い残_億円)}</span><span class="chg ${cls(mg.買い残前週比_億円)}">${signed(mg.買い残前週比_億円, 0)}億</span></div>
           <div class="row"><span class="name">信用売り残</span><span class="val">${oku(mg.売り残_億円)}</span><span class="chg ${cls(mg.売り残前週比_億円)}">${signed(mg.売り残前週比_億円, 0)}億</span></div>
           <div class="row"><span class="name">信用倍率</span><span class="val">${fmt(mg.信用倍率, 2)}倍</span></div>` : ""}
    <a class="link-btn" href="${esc(w.信用評価損益率のページ || SINYOU_URL)}" target="_blank" rel="noopener">信用評価損益率を見る(nikkei225jp.com)</a>`;

  const jgb = e.日本10年債;
  const asia = quoteRows(e.アジア) + (jgb ? `<div class="row${jgb.グラフ ? " tap" : ""}"${tapAttr(jgb.グラフ, "日本10年債利回り(%)")}><span class="name">日本10年債利回り <span class="muted small">${esc(md(jgb.日付))}</span></span><span class="val">${fmt(jgb.利回り, 3)}%</span>${chg(jgb.前日差, 3, "")}</div>` : "");

  return [
    card("地合いグラフ", jiaiHtml(e.地合いグラフ), e.地合いグラフ ? `${md(e.地合いグラフ.dates.at(-1))}まで` : ""),
    card("日帰り空売り(寄りで売り・大引けで買い戻し)", nikkariHtml(e.日帰り空売り), e.日帰り空売り ? `候補${e.日帰り空売り.候補.length}銘柄` : ""),
    card("急騰回転の空売り(寄りで売り・4日目の引けで買い戻し)", kaitenHtml(e.急騰回転の空売り), e.急騰回転の空売り ? `候補${e.急騰回転の空売り.候補.length}銘柄` : ""),
    card("明日の空売り銘柄",
      `<div class="sub-title">① 5日連続陽線のあと</div>` + shortHtml(e.明日の空売り)
      + `<div class="sub-title">② 高値から連続陰線のあと</div>` + gapHtml(e.明日の空売り_ギャップ),
      e.明日の空売り ? `${e.明日の空売り.一覧.length + (e.明日の空売り_ギャップ?.一覧.length ?? 0)}銘柄` : ""),
    card("明日の買い候補(決算後急落)", buyHtml(e.明日の買い_決算), e.明日の買い_決算 ? `${e.明日の買い_決算.一覧.length}銘柄` : ""),
    card("上方修正の先回り(引けで買い)", upHtml(e.上方修正の先回り), e.上方修正の先回り ? `${e.上方修正の先回り.一覧.length}銘柄` : ""),
    card("75日線タッチ(引けで買い)", maHtml(e["75日線タッチ"]), e["75日線タッチ"] ? `保有${e["75日線タッチ"].保有.length}銘柄` : ""),
    card("下で買う(-5%・-10%の指値)", shitaHtml(e.下で買う), e.下で買う ? `候補${(e.下で買う.候補?.["5"] || []).length + (e.下で買う.候補?.["10"] || []).length}・保有${e.下で買う.保有.length}銘柄` : ""),
    card("出来高水準の増加(3日以上)", volLevelHtml(e.出来高水準の増加), e.出来高水準の増加 ? `${e.出来高水準の増加.一覧.length}銘柄` : ""),
    card("指数", quoteRows(idx), e.対象日 ? dayLabel(e.対象日) : ""),
    card("地合い(東証全体)", breadth),
    card("業種別 騰落率", sectorHtml),
    card("資金が集まっている業種", flowHtml, `${flowDays}日平均売買代金の増減`),
    card("連続陽線・連続陰線", candleHtml, "代金7億円以上"),
    card(`年初来高値 ${e.年初来高値?.length ?? 0}銘柄`, ytdHtml, "20日平均代金7億円以上"),
    card("週次の需給", weekly),
    card("アジア・国内金利", asia),
  ].join("");
}

// ---------- 注目タブ ----------
function reactionHtml(r) {
  if (!r) return `<span class="muted small">反応待ち</span>`;
  const extra = [r.ストップ高 && "ストップ高", r.ストップ安 && "ストップ安", isNum(r.出来高倍率) && r.出来高倍率 >= 2 && `出来高${fmt(r.出来高倍率, 1)}倍`].filter(Boolean).join(" ");
  return `${chg2(r.前日比率, r.前日比)}${extra ? ` <span class="muted small">${esc(extra)}</span>` : ""}`;
}
function groupByCode(list) {
  // 同じ銘柄の開示(決算と業績修正など)を1件にまとめる。並び順は最初に出てきた順
  const map = new Map();
  for (const x of list) {
    const g = map.get(x.コード);
    if (g) {
      g.開示.push(x);
      for (const k of x.種類 || []) if (!g.種類.includes(k)) g.種類.push(k);
    } else {
      map.set(x.コード, { ...x, 種類: [...(x.種類 || [])], 開示: [x] });
    }
  }
  return [...map.values()];
}
function materialItems(list) {
  return list.map((x) => `<div class="item">
      <div class="item-head"><span class="tap stock-name"${stockTap(x.コード, x.社名)}>${stockName(x.コード, x.社名)}</span><span class="reaction">${reactionHtml(x.反応)}</span></div>
      <div class="item-title">${x.種類.map((k) => `<span class="tag">${esc(k)}</span>`).join("")}</div>
      ${x.開示.map((d) => `<div class="item-title"><a href="${esc(d.資料)}" target="_blank" rel="noopener">${esc(d.表題)}</a>
        <span class="muted small">${esc(dayLabel(d.日付))} ${esc(d.時刻)}</span></div>`).join("")}
    </div>`).join("");
}
function stockTable(list, cols, months = 12, extraOf = () => "") {
  // extraOf: 銘柄ごとにチャートの画面へ渡す追加の印
  if (!list?.length) return `<div class="empty">該当なし</div>`;
  return `<div class="scroll-x"><table class="table"><tr><th>銘柄</th>${cols.map((c) => `<th>${esc(c.label)}</th>`).join("")}</tr>
    ${list.map((x) => `<tr class="tap"${stockTap(x.コード, x.銘柄名, months, extraOf(x))}><td class="stock">${x.白抜き ? `<span class="knockout">${stockName(x.コード, x.銘柄名)}</span>` : stockName(x.コード, x.銘柄名)}</td>${cols.map((c) => `<td>${c.html(x)}</td>`).join("")}</tr>`).join("")}
  </table></div>`;
}

function renderAttention() {
  const e = state.data.evening, m = state.data.morning;
  if (!e) return `<div class="card empty">夜のデータがまだありません。</div>`;
  const a = e.注目 || {};
  const special = groupByCode(a.特に注目 || []);

  // 引け後の材料: 朝のデータの方が新しければ、朝に集めた「夜間の開示」を使う
  const useMorning = m && m.更新 > e.更新;
  const after = useMorning ? (m.夜間の開示 || []) : (a.引け後の材料 || []);

  const all = [...(a.材料 || []), ...after];
  const kinds = ["すべて", ...new Set(all.flatMap((x) => x.種類 || []))];
  const kind = kinds.includes(state.ui.kind) ? state.ui.kind : "すべて";
  const pick = (list) => kind === "すべて" ? list : list.filter((x) => (x.種類 || []).includes(kind));
  const mats = groupByCode(pick(a.材料 || [])), afters = groupByCode(pick(after));

  const moverKinds = ["値上がり率", "出来高急増", "ストップ高", "ストップ安", "新高値"];
  const mv = (a.値動き || {})[state.ui.mover] || [];
  const moverCols = [
    { label: "終値", html: (x) => fmt(x.終値, 0) },
    { label: "前日比", html: (x) => chg2(x.前日比率, x.前日比) },
    { label: "代金", html: (x) => `${fmt(x.売買代金_億円, 1)}億` },
    { label: "出来高", html: (x) => isNum(x.出来高倍率) ? `${fmt(x.出来高倍率, 1)}倍` : "—" },
  ];

  const sortKey = { 代金: "5日平均売買代金_億円", "10日前比": "10日前比", "20日前比": "20日前比" }[state.ui.top30];
  const top = [...(a.売買代金上位30 || [])].sort((p, q) => (q[sortKey] ?? -Infinity) - (p[sortKey] ?? -Infinity));
  const topCols = [
    { label: "5日平均", html: (x) => `${fmt(x["5日平均売買代金_億円"], 0)}億` },
    { label: "10日前比", html: (x) => chg(x["10日前比"], 0) },
    { label: "20日前比", html: (x) => chg(x["20日前比"], 0) },
    { label: "前日比", html: (x) => chg2(x.前日比率, x.前日比) },
  ];

  return [
    card("★ 特に注目", special.length ? materialItems(special) : `<div class="empty">材料と大きな値動きが重なった銘柄はありません</div>`, "材料+値動き"),
    card(`材料が出た銘柄 ${mats.length}件`, chips("kind", kinds, kind) + (materialItems(limited("mats", mats, 15)) || `<div class="empty">該当なし</div>`) + moreButton("mats", 15, mats.length), "値動きは開示後の最初の取引日"),
    card(`引け後の材料 ${afters.length}件`, (materialItems(limited("afters", afters, 15)) || `<div class="empty">該当なし</div>`) + moreButton("afters", 15, afters.length), useMorning ? "今朝までの開示" : "反応待ち"),
    card("値動きが目立った銘柄", chips("mover", moverKinds, state.ui.mover) + stockTable(mv, moverCols), "代金7億円以上"),
    card("売買代金 上位30銘柄", chips("top30", ["代金", "10日前比", "20日前比"], state.ui.top30) + stockTable(top, topCols), "5日平均売買代金"),
  ].join("");
}

// ---------- 予定タブ ----------
function renderSchedule() {
  const c = state.data.calendar;
  if (!c) return `<div class="card empty">予定のデータがまだありません。</div>`;
  const today = todayIso();
  const byDay = {};
  for (const ev of c.予定 || []) (byDay[ev.日付] ||= []).push(ev);
  const days = Object.keys(byDay).sort();
  if (!days.length) return card("予定", `<div class="empty">予定はありません</div>`);
  return `<div class="card">${days.map((d) => `<div class="day">
      <div class="day-head${d === today ? " today" : ""}">${esc(dayLabel(d))}${d === today ? " 今日" : ""}</div>
      ${byDay[d].map((ev) => `<div class="event${ev.重要 ? " important" : ""}"><span class="time">${esc(ev.時刻 || "")}</span><span class="what">${ev.重要 ? `<span class="tag star">★</span>` : ""}${esc(ev.内容)}</span></div>`).join("")}
    </div>`).join("")}</div>`;
}

// ---------- チャート ----------
const chartCache = new Map();

async function fetchChart(path) {
  if (chartCache.has(path)) return chartCache.get(path);
  const p = path.split("/").map(encodeURIComponent).join("/");
  let r;
  if (LOCAL) {
    const dir = new URLSearchParams(location.search).get("charts") || "chart_out";   // ?charts=chart_local_test で試しのチャートを読む
    r = await fetch(`../stock-data/${encodeURIComponent(dir)}/${p}.json?t=${Date.now()}`, { cache: "no-store" });
  } else {
    const token = store.get("token");
    if (!token) throw new Error("データを読む鍵が未設定です");
    r = await fetch(`https://api.github.com/repos/${REPO}/contents/${p}.json?ref=charts`, { headers: apiHeaders(token), cache: "no-store" });
  }
  if (r.status === 404) throw new Error("このグラフのデータはまだありません(次の収集のあとに出ます)");
  if (!r.ok) throw new Error(`グラフを読めませんでした(HTTP ${r.status})`);
  const d = await r.json();
  chartCache.set(path, d);
  return d;
}

function sma(values, n) {
  // 移動平均(n日)。日数が足りないところや、途中に値のない日があるところは空
  const out = [];
  let sum = 0, missing = 0;
  for (let i = 0; i < values.length; i++) {
    if (isNum(values[i])) sum += values[i]; else missing++;
    if (i >= n) { if (isNum(values[i - n])) sum -= values[i - n]; else missing--; }
    out.push(i >= n - 1 && missing === 0 ? sum / n : null);
  }
  return out;
}
function niceTicks(lo, hi, count = 4) {
  const raw = (hi - lo) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((k) => k * mag).find((s) => s >= raw);
  const out = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) out.push(Number(v.toPrecision(12)));
  return out;
}
function axisNum(v) {
  const a = Math.abs(v);
  return v.toLocaleString("ja-JP", { maximumFractionDigits: a >= 100 ? 0 : a >= 10 ? 1 : 2 });
}
function volText(v) {
  if (!isNum(v)) return "—";
  if (v >= 1e8) return `${(v / 1e8).toFixed(1)}億株`;
  if (v >= 1e4) return `${Math.round(v / 1e4).toLocaleString("ja-JP")}万株`;
  return `${v.toLocaleString("ja-JP")}株`;
}
function changeText(now, prev) {
  if (!isNum(now) || !isNum(prev) || prev === 0) return "";
  const r = (now / prev - 1) * 100;
  return `<span class="${cls(r)}">${amount(now - prev)}(${signed(r, 2, "%")})</span>`;
}

function drawChart(box, d, months) {
  const candle = d.種類 === "ローソク足";
  const n = d.日付?.length || 0;
  const s0 = months === 6 ? Math.max(0, n - 125) : 0;
  const cut = (a) => (a || []).slice(s0);
  const dates = cut(d.日付), m = dates.length;
  const series = candle ? [] : (d.系列 || [{ 名前: d.名前, 値: d.値 }]).map((x) => ({ ...x, 全: x.値, 値: cut(x.値) }));
  const O = candle ? cut(d.始) : [], H = candle ? cut(d.高) : [], L = candle ? cut(d.安) : [], C = candle ? cut(d.終) : [], V = candle ? cut(d.量) : [];
  const ma = candle ? [{ 名前: "25日線", c: "ma25", 値: cut(sma(d.終, 25)) }, { 名前: "75日線", c: "ma75", 値: cut(sma(d.終, 75)) }] : [];

  let lo = Infinity, hi = -Infinity;
  const take = (v) => { if (isNum(v)) { lo = Math.min(lo, v); hi = Math.max(hi, v); } };
  if (candle) { H.forEach(take); L.forEach(take); ma.forEach((x) => x.値.forEach(take)); } else series.forEach((x) => x.値.forEach(take));
  if (!m || !isFinite(lo)) { box.innerHTML = `<div class="empty">データがありません</div>`; return; }
  if (hi === lo) { hi += 1; lo -= 1; }
  const padv = (hi - lo) * 0.06; lo -= padv; hi += padv;

  const W = Math.max(280, Math.round(box.clientWidth || 340));
  const PR = 44, PH = 190, GAP = candle ? 6 : 0, VH = candle ? 48 : 0, XL = 16;
  const TH = PH + GAP + VH + XL;
  const pw = W - PR, step = pw / m;
  const X = (i) => (i + 0.5) * step;
  const Y = (v) => 6 + (hi - v) / (hi - lo) * (PH - 12);
  const f1 = (v) => v.toFixed(1);

  let g = "";
  for (const t of niceTicks(lo, hi)) g += `<line class="grid" x1="0" x2="${f1(pw)}" y1="${f1(Y(t))}" y2="${f1(Y(t))}"/><text class="axis" x="${f1(pw + 4)}" y="${f1(Y(t) + 3.5)}">${axisNum(t)}</text>`;
  let lastM = dates[0].slice(5, 7), lastX = -99;
  dates.forEach((iso, i) => {
    const mo = iso.slice(5, 7);
    if (mo === lastM) return;
    lastM = mo;
    if (X(i) - lastX < 30 || X(i) > pw - 14) return;
    lastX = X(i);
    g += `<line class="grid" x1="${f1(X(i))}" x2="${f1(X(i))}" y1="0" y2="${PH + GAP + VH}"/><text class="axis" x="${f1(X(i) + 2)}" y="${TH - 4}">${mo === "01" ? `${iso.slice(2, 4)}年1月` : `${Number(mo)}月`}</text>`;
  });

  const path = (vals) => {
    let p = "", pen = false;
    vals.forEach((v, i) => { if (isNum(v)) { p += `${pen ? "L" : "M"}${f1(X(i))},${f1(Y(v))}`; pen = true; } else pen = false; });
    return p;
  };
  if (candle) {
    const bw = Math.max(1, step * 0.65);
    for (let i = 0; i < m; i++) {
      const c = C[i]; if (!isNum(c)) continue;
      const o = isNum(O[i]) ? O[i] : c, k = c >= o ? "up" : "down";
      g += `<line class="wick ${k}" x1="${f1(X(i))}" x2="${f1(X(i))}" y1="${f1(Y(H[i]))}" y2="${f1(Y(L[i]))}"/>`;
      g += `<rect class="body ${k}" x="${f1(X(i) - bw / 2)}" y="${f1(Y(Math.max(o, c)))}" width="${f1(bw)}" height="${f1(Math.max(1, Math.abs(Y(o) - Y(c))))}"/>`;
    }
    for (const x of ma) g += `<path class="line ${x.c}" d="${path(x.値)}"/>`;
    const vmax = Math.max(1, ...V.filter(isNum));
    const vb = PH + GAP + VH;
    for (let i = 0; i < m; i++) {
      if (!isNum(V[i])) continue;
      const hgt = V[i] / vmax * VH, k = isNum(C[i]) && C[i] >= (isNum(O[i]) ? O[i] : C[i]) ? "up" : "down";
      g += `<rect class="vol ${k}" x="${f1(X(i) - bw / 2)}" y="${f1(vb - hgt)}" width="${f1(bw)}" height="${f1(Math.max(0.5, hgt))}"/>`;
    }
    g += `<text class="axis" x="${f1(pw + 4)}" y="${PH + GAP + 10}">出来高</text>`;
  } else {
    for (const x of series) g += `<path class="line ${x.色 || "main"}" d="${path(x.値)}"/>`;
  }
  g += `<line class="cross" x1="0" x2="0" y1="0" y2="${PH + GAP + VH}" visibility="hidden"/>`;

  // 期間の変化(先頭と最後の値)
  const first = candle ? C.find(isNum) : series[0].値.find(isNum);
  const last = candle ? [...C].reverse().find(isNum) : [...series[0].値].reverse().find(isNum);
  const legend = candle
    ? `<span><i class="sw ma25"></i>25日線</span><span><i class="sw ma75"></i>75日線</span>`
    : series.length > 1 ? series.map((x) => `<span><i class="sw ${x.色 || "main"}"></i>${esc(x.名前)}</span>`).join("") : "";
  const period = series.length > 1 ? "" : `<span>${months === 6 ? "半年" : "1年"}の変化 ${changeText(last, first)}</span>`;

  box.innerHTML = `<div class="readout"></div>
    <svg viewBox="0 0 ${W} ${TH}" width="${W}" height="${TH}" role="img" aria-label="${esc(d.名前 || "")}のグラフ">${g}</svg>
    <div class="legend">${legend}${period}</div>`;

  const readout = box.querySelector(".readout"), svg = box.querySelector("svg"), cross = svg.querySelector(".cross");
  const read = (i) => {
    const iso = dates[i];
    if (candle) {
      const prev = i > 0 ? C[i - 1] : d.終[s0 - 1];
      return `<b>${esc(md(iso))}</b> 終値 ${fmt(C[i], 1)} ${changeText(C[i], prev)}<br><span class="muted">始 ${fmt(O[i], 1)} 高 ${fmt(H[i], 1)} 安 ${fmt(L[i], 1)} 出来高 ${volText(V[i])}</span>`;
    }
    return `<b>${esc(md(iso))}</b> ` + series.map((x) => {
      const prev = i > 0 ? x.値[i - 1] : x.全[s0 - 1];
      return `${series.length > 1 ? esc(x.名前) + " " : ""}${fmt(x.値[i])} ${series.length > 1 ? "" : changeText(x.値[i], prev)}`;
    }).join(" / ");
  };
  readout.innerHTML = read(m - 1);
  const move = (ev) => {
    const r = svg.getBoundingClientRect();
    const i = Math.min(m - 1, Math.max(0, Math.floor((ev.clientX - r.left) * (W / r.width) / step)));
    cross.setAttribute("x1", f1(X(i))); cross.setAttribute("x2", f1(X(i)));
    cross.setAttribute("visibility", "visible");
    readout.innerHTML = read(i);
  };
  svg.addEventListener("pointerdown", move);
  svg.addEventListener("pointermove", move);
}

// 下から出る画面(チャート・業種の詳細)。stack は「業種 → 銘柄」のように重ねて開いた順
const sheet = { stack: [], pending: [] };
const sheetDialog = $("#chart");

function rangeChips(v, extra = "") {
  // extra: ボタンの右に並べる文字(5日連続陽線の実体の中心と終値など)
  return `<div class="chips">${[[6, "半年"], [12, "1年"]].map(([n, label]) => `<button class="chip${v.months === n ? " on" : ""}" data-range="${n}">${label}</button>`).join("")}${extra}</div>`;
}
function bodyMidText(d) {
  // 最新日(5日連続陽線の5日目)のローソク足の実体の真ん中 = (始値 + 終値) ÷ 2 と、終値
  const o = d.始?.at(-1), c = d.終?.at(-1), h = d.高?.at(-1);
  if (!isNum(o) || !isNum(c) || c <= o) return "";
  const p = (v) => v.toLocaleString("ja-JP", { maximumFractionDigits: 1 });
  // 上ひげ(高値 − 終値)が終値の2%以上なら、赤い字で添える
  const longWick = isNum(h) && (h - c) / c >= 0.02 ? `<span class="range-warn">2%以上</span>` : "";
  return `<span class="range-info">実体の中心 ${p(Math.ceil((o + c) / 2))} 終値 ${p(c)}</span>${longWick}`;   // 中心は小数点以下を切り上げる
}
function chartBox(d, months) {
  sheet.pending.push({ d, months });
  return `<div class="chart-box" data-i="${sheet.pending.length - 1}"></div>`;
}
function stockView(d, v) {
  const code = d.コード || v.path.split("/").pop();
  return rangeChips(v, v.mid ? bodyMidText(d) : "") + chartBox(d, v.months)
    + `<p class="muted small">ローソク足は赤が陽線、緑が陰線。グラフを指でなぞると、その日の値が出ます。</p>`
    + `<a class="link-btn" href="https://kabutan.jp/stock/?code=${encodeURIComponent(code)}" target="_blank" rel="noopener">株探で詳しく見る</a>`;
}
function lineView(d, v) {
  return rangeChips(v) + chartBox(d, v.months) + `<p class="muted small">グラフを指でなぞると、その日の値が出ます。</p>`;
}
function sectorView(d, v) {
  const cols = [
    { label: "終値", html: (x) => fmt(x.終値, 0) },
    { label: "前日比", html: (x) => chg2(x.前日比率, x.前日比) },
    { label: "5日平均", html: (x) => `${fmt(x["5日平均売買代金_億円"], 0)}億` },
    { label: "10日前比", html: (x) => chg(x["10日前比"], 0) },
  ];
  return `<h3 class="sheet-sub">売買代金の多い${d.上位?.length || 0}銘柄 <span class="muted small">(全${d.銘柄数 ?? "—"}銘柄)</span></h3>
    ${stockTable(d.上位, cols, 6)}
    <p class="muted small">銘柄をタップすると半年のチャートが出ます。代金は5日平均、10日前比は5日平均売買代金の増減。</p>
    ${rangeChips(v)}
    <h3 class="sheet-sub">${esc(d.値動き?.名前 || "値動き")}</h3>${d.値動き ? chartBox(d.値動き, v.months) : ""}
    <h3 class="sheet-sub">${esc(d.売買代金?.名前 || "売買代金")}</h3>${d.売買代金 ? chartBox(d.売買代金, v.months) : ""}`;
}

async function drawSheet() {
  const v = sheet.stack.at(-1);
  if (!v) return;
  $("#chart-title").innerHTML = esc(v.title) + (v.badge ? ` <span class="title-badge">${esc(v.badge)}</span>` : "");
  $("#chart-back").hidden = sheet.stack.length < 2;
  const body = $("#chart-body");
  body.innerHTML = `<div class="empty">読み込み中…</div>`;
  try {
    const d = await fetchChart(v.path);
    if (sheet.stack.at(-1) !== v) return;   // 読み込み中に別の画面に切り替わった
    sheet.pending = [];
    body.innerHTML = v.kind === "sector" ? sectorView(d, v) : d.種類 === "ローソク足" ? stockView(d, v) : lineView(d, v);
    body.querySelectorAll(".chart-box").forEach((box) => { const p = sheet.pending[box.dataset.i]; drawChart(box, p.d, p.months); });
  } catch (e) {
    body.innerHTML = `<div class="empty">${esc(e.message || String(e))}</div>`;
  }
}

function openSheet(el) {
  const v = { path: el.dataset.chart, title: el.dataset.title || "", badge: el.dataset.badge || "", mid: el.dataset.mid === "1", kind: el.dataset.kind || "chart", months: Number(el.dataset.months) || 12 };
  if (sheetDialog.open) {
    sheet.stack.push(v);
  } else {
    sheet.stack = [v];
    sheetDialog.showModal();
  }
  drawSheet();
  $("#chart-body").scrollTop = 0;
}
function backSheet() {
  if (sheet.stack.length > 1) { sheet.stack.pop(); drawSheet(); return true; }
  return false;
}
$("#chart-close").addEventListener("click", () => sheetDialog.close());
$("#chart-back").addEventListener("click", backSheet);
// スマホの「戻る」: 業種から銘柄を開いているときは業種に戻る。それ以外は閉じる
sheetDialog.addEventListener("cancel", (ev) => { if (backSheet()) ev.preventDefault(); });
sheetDialog.addEventListener("close", () => { sheet.stack = []; $("#chart-body").innerHTML = ""; });
sheetDialog.addEventListener("click", (ev) => { if (ev.target === sheetDialog) sheetDialog.close(); });   // 外側を押したら閉じる

// ---------- 全体 ----------
const RENDER = { morning: renderMorning, evening: renderEvening, attention: renderAttention, schedule: renderSchedule };

function updatedText() {
  const { morning, evening, calendar } = state.data;
  const d = { morning, evening, attention: evening, schedule: calendar }[state.tab];
  return d?.更新 ? `${d.更新} 更新` : "";
}

function render() {
  renderNotices();
  for (const name of Object.keys(RENDER)) {
    const el = $(`#tab-${name}`);
    el.hidden = name !== state.tab;
    if (name === state.tab) el.innerHTML = RENDER[name]();
  }
  document.querySelectorAll(".tabbar button").forEach((b) => b.classList.toggle("on", b.dataset.tab === state.tab));
  $("#updated").textContent = updatedText();
}

function setTab(tab) {
  state.tab = tab;
  store.set("tab", tab);
  render();
  window.scrollTo(0, 0);
}

function initialTab() {
  const forced = new URLSearchParams(location.search).get("tab");   // ?tab=evening などで最初のタブを指定できる
  if (forced && RENDER[forced]) return forced;
  const h = jstHour();
  if (h < 12) return "morning";
  if (h >= 15) return "evening";
  return store.get("tab") || "morning";
}

document.addEventListener("click", (ev) => {
  if (ev.target.closest("a")) return;   // リンク(開示の資料など)はそのまま開く
  const t = ev.target.closest("button, [data-chart]");
  if (!t) return;
  if (t.dataset.run) return startRun(t.dataset.run);
  if (t.dataset.chart) return openSheet(t);
  if (t.dataset.range) { const v = sheet.stack.at(-1); if (v) { v.months = Number(t.dataset.range); drawSheet(); } return; }
  if (t.dataset.tab) return setTab(t.dataset.tab);
  if (t.dataset.chip) { state.ui[t.dataset.chip] = t.dataset.value; state.ui.more = {}; return render(); }
  if (t.dataset.more) { state.ui.more[t.dataset.more] = true; return render(); }
  if (t.dataset.toggle) { state.ui[t.dataset.toggle] = !state.ui[t.dataset.toggle]; return render(); }
  if (t.dataset.jhide) { const h = state.ui.jiaiHide; h[t.dataset.jhide] = !h[t.dataset.jhide]; return render(); }
});

$("#reload").addEventListener("click", loadAll);

// 設定(データを読む鍵)
const dialog = $("#settings");
$("#open-settings").addEventListener("click", () => {
  const t = store.get("token");
  $("#token").value = "";
  $("#token-status").textContent = LOCAL ? "開発用の PC では鍵なしで読みます。" : t ? `設定済み(末尾 …${t.slice(-4)})` : "未設定です。";
  showRun();
  dialog.showModal();
  if (!run.busy) refreshRun();   // 最後の収集の状態を出す
});
$("#save-token").addEventListener("click", (ev) => {
  const v = $("#token").value.trim();
  if (!v) return;
  ev.preventDefault();
  store.set("token", v);
  for (const name of FILES) { store.del(`etag:${name}`); }
  dialog.close();
  loadAll();
});

// アプリに戻ってきたとき、前回の読み込みから10分以上たっていれば読み直す
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && Date.now() - state.lastLoad > 10 * 60 * 1000) {
    state.tab = initialTab();
    loadAll();
  }
});

if ("serviceWorker" in navigator && !LOCAL) {
  navigator.serviceWorker.register("sw.js").catch(() => { /* 使えない環境では、毎回読み込むだけ */ });
}

state.tab = initialTab();
loadCached();
render();
loadAll();
