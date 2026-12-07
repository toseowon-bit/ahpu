// 어푸 보호자 앱 — 자녀 알레르기 기준 식품 표시 대조 + 회수·판매중지 확인.
// 서버에 Supabase 제품 데이터가 연결되어 있으면 검색·상세는 실제 제품(#/item/<id>)을 쓰고, 아니면 가상 카탈로그(catalog.js)로 동작한다.
// 실제 제품 모드에서는 관심 제품·최근 확인도 실제 제품 id를 이 기기에 저장하고, 보여 줄 때 서버에서 최신 정보를 다시 불러온다. 회수 화면·제품 상세의 회수 정보는 Supabase에 적재된 식품안전나라 회수·판매중지(I0490) 공고를 보여 준다. 서버 전송 없음, 자녀 정보는 이 기기의 localStorage에만 저장(실패해도 동작).

import {DATA_DATE, ALLERGENS, selectedSummary, CATEGORIES, ICONS, BUNDLES, RECALLS, productById, recallOf, STATUS,
 compareChild, overallStatus, alternativesFor, parseLookup, searchProducts} from './catalog.js';
import {own, parseHash} from './route.js';
import {findAllergenMentions, findCompositeIngredients} from './allergen-keywords.js';

const STORE_KEY = 'ahpu-app-v1';
const MAX_CHILDREN = 6;

// ---------- 상태 (저장값은 신뢰하지 않고 형식을 다시 확인한다) ----------
// 실제 제품(Supabase) id는 UUID다. 가상 카탈로그 id(p01 등)와 겹치지 않는다.
const isReal = id => typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
const blank = () => ({consent:false, children:[], favorites:[], history:[]});
const str = (v, n) => typeof v === 'string' ? v.slice(0, n) : '';
function sanitize(raw) {
 const s = blank();
 if (!raw || typeof raw !== 'object') return s;
 s.consent = raw.consent === true;
 if (Array.isArray(raw.children)) s.children = raw.children
  .filter(c => c && typeof c.id === 'string' && typeof c.alias === 'string' && c.alias.trim())
  .slice(0, MAX_CHILDREN)
  .map(c => ({id:str(c.id,24), alias:str(c.alias.trim(),10), age:Math.min(6,Math.max(0,Math.trunc(Number(c.age))||0)),
   allergens:(Array.isArray(c.allergens)?c.allergens:[]).filter(a => ALLERGENS.includes(a)),
   custom:(Array.isArray(c.custom)?c.custom:[]).filter(x => typeof x === 'string' && x.trim()).map(x => x.trim().slice(0,20)).slice(0,5)}));
 const items = list => (Array.isArray(list)?list:[]).filter(x => x && (productById(x.pid) || isReal(x.pid)) && typeof x.at === 'string')
  .map(x => ({pid:x.pid, at:x.at.slice(0,10), ...(isReal(x.pid) ? {name:str(x.name,100)} : {})}));
 s.favorites = items(raw.favorites);
 s.history = items(raw.history).slice(0, 20);
 return s;
}
let storageOk = true;
let S = blank();
try { S = sanitize(JSON.parse(localStorage.getItem(STORE_KEY) || 'null')); } catch { storageOk = false; }
const save = () => { try { localStorage.setItem(STORE_KEY, JSON.stringify(S)); storageOk = true; } catch { storageOk = false; } };

// ---------- 도우미 ----------
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const today = () => new Date().toISOString().slice(0,10);
const uid = p => p + Math.random().toString(36).slice(2,10);
const $ = s => document.querySelector(s);
const seal = (cls='seal') => `<svg class="${cls}" aria-hidden="true"><use href="#seal"/></svg>`;
const badge = key => `<span class="badge ${STATUS[key].cls}">${STATUS[key].label}</span>`;
const ageText = c => `만 ${c.age}세`;
const allergyText = c => [...c.allergens, ...c.custom].join(' · ') || '등록 항목 없음';
const isFav = pid => S.favorites.some(f => f.pid === pid);
const overall = pid => overallStatus(pid, S.children);
// 지금 데이터 출처에 맞는 저장 항목만 보여 준다(실제 제품 모드 ↔ 가상 카탈로그 모드의 기록이 섞여 있을 수 있음).
const mine = list => list.filter(x => CATALOG === 'supabase' ? isReal(x.pid) : !!productById(x.pid));
const remember = (pid, name) => { if (S.history[0]?.pid === pid) return; S.history = [{pid, at:today(), ...(isReal(pid) ? {name:str(name,100)} : {})}, ...S.history.filter(h => h.pid !== pid)].slice(0, 20); save(); };
const go = h => { if (location.hash === '#' + h) route(); else location.hash = h; };
function toast(msg) { const el = document.createElement('div'); el.textContent = msg; $('#toast').append(el); setTimeout(() => el.remove(), 3000); }
const disclaimer = (extra = '') => `<p class="disclaimer">어푸는 알레르기를 진단하거나 섭취 가능 여부를 판단하지 않습니다. 다시 확인할 항목을 보여줄 뿐이며 안전을 보증하지 않습니다. 구매·섭취 전 실제 포장지 표시를 직접 확인하세요. ${extra}</p>`;
const storageWarn = () => storageOk ? '' : '<div class="card warn small">이 브라우저에서 저장이 차단되어, 창을 닫으면 입력한 내용이 사라집니다.</div>';

function productItem(p, extra = '') {
 return `<li><a class="pitem" href="#/product/${p.id}"><div class="thumb" aria-hidden="true">${ICONS[p.category]}</div>
  <div class="body"><strong>${esc(p.name)}</strong><div class="meta">${esc(p.maker)} · ${p.category} · ${p.stage}개월+${extra}</div><div class="mt-xs">${badge(overall(p.id))}</div></div>
  <span class="chev" aria-hidden="true">›</span></a></li>`;
}

// ---------- 화면 ----------
const screens = {};
const TAB_OF = {home:'home', search:'search', product:'search', candidates:'search', unregistered:'search', alternatives:'search',
 favorites:'favorites', recalls:'recalls', kids:'kids', 'kid-new':'kids', 'kid-edit':'kids', live:'search', item:'search'};

// 제품 데이터 출처. 서버 /api/status가 supabase라고 알려 줄 때만 실제 제품 검색으로 바꾼다(실패하면 가상 카탈로그 유지).
let CATALOG = 'demo';

screens.welcome = () => `<div class="welcome card">${seal()}<h1>우리 아이 기준으로<br>식품을 확인해요</h1>
 <ul><li><strong>어푸는 알레르기를 진단하지 않아요.</strong> 의사 진단을 받았거나 식이 제한 중인 0~6세 자녀의 보호자를 위한 앱이에요.</li>
 <li>결과는 안전을 보증하지 않고, <strong>다시 확인할 항목</strong>을 알려 드려요.</li>
 <li>구매 전·섭취 전 포장지 표시를 직접 확인해 주세요.</li>
 <li>자녀 정보(별칭·나이·알레르기 항목)는 <strong>이 기기에만</strong> 저장되고 어디에도 전송되지 않아요. 회원가입이 없어요.</li></ul>
 <form data-form="consent"><label class="check"><input type="checkbox" name="agree" required> 위 내용을 확인했어요</label>
 <button class="btn block">시작하기</button></form></div>`;

screens.home = () => {
 const real = CATALOG === 'supabase';
 const hist = mine(S.history).slice(0, 5), favs = mine(S.favorites);
 const recent = real ? [] : hist.map(h => productById(h.pid));
 const recentHtml = real ? (hist.length ? realList(hist) : '')
  : recent.length ? `<ul class="plist mt">${recent.map(p => productItem(p)).join('')}</ul>` : '';
 const kids = S.children.length
  ? `<div class="kids-strip">${S.children.map(c => `<a class="kid-chip" href="#/kids"><div class="thumb" aria-hidden="true">${esc(c.alias[0])}</div><div><strong>${esc(c.alias)}</strong><div class="meta">${esc(allergyText(c))}</div></div></a>`).join('')}</div>`
  : `<div class="card notice mb0"><h3>자녀를 먼저 등록해 주세요</h3><p class="small">알레르기 항목을 등록하면 제품 표시를 아이 기준으로 대조해 드려요.</p><a class="btn block" href="#/kid-new">자녀 등록하기</a></div>`;
 return `<div class="page">
 <section class="hero">${seal('seal seal-hero')}<h1>먹기 전에,<br>한 번 더 확인해요</h1>
  <form data-form="lookup" role="search"><label for="q" class="small">제품명 검색 또는 쿠팡 상품 링크 붙여넣기</label>
  <div class="searchbox"><input type="search" id="q" name="q" required maxlength="200" enterkeyhint="search" autocomplete="off" placeholder="예: 쌀과자, 진밥"><button class="btn">확인</button></div></form>
  <div class="examples" aria-label="예시 입력"><button type="button" data-act="fill" data-v="쌀과자">쌀과자</button>${real ? '<button type="button" data-act="fill" data-v="진밥">진밥</button><button type="button" data-act="fill" data-v="치즈">치즈</button>' : '<button type="button" data-act="fill" data-v="https://www.coupang.com/vp/products/1001">쿠팡 링크 예시</button><button type="button" data-act="fill" data-v="https://www.coupang.com/vp/products/2002">묶음 상품 예시</button>'}</div>
 </section>
 <section class="card"><div class="between"><h2 class="mb0">우리 아이</h2><a class="small" href="#/kids">관리</a></div><div class="mt">${kids}</div></section>
 <section class="card"><div class="between"><h2 class="mb0">최근 확인한 제품</h2>${favs.length ? `<a class="small" href="#/favorites">관심 제품 ${favs.length}개</a>` : ''}</div>
  ${recentHtml || '<p class="muted small mt mb0">아직 확인한 제품이 없어요. 위에서 제품명을 검색해 보세요.</p>'}</section>
 <section class="card soft"><div class="between"><h2 class="mb0">최근 회수·판매중지</h2><a class="small" href="#/recalls">전체 보기</a></div>
  ${real ? '<div class="mt" data-load="db-recalls" data-limit="3" aria-live="polite"><p class="muted small mb0">불러오는 중…</p></div>'
  : `<ul class="plist mt">${RECALLS.slice(0,2).map(r => productItem(productById(r.pid), ` · ${r.type} ${r.date}`)).join('')}</ul>`}</section>
 ${storageWarn()}${disclaimer(real ? '' : `데이터 기준일 ${DATA_DATE}.`)}</div>`;
};

screens.search = (_, params) => {
 if (CATALOG === 'supabase') return realSearch(params);
 const q = params.get('q') || '', cat = params.get('cat') || '';
 const items = searchProducts(q, CATEGORIES.includes(cat) ? cat : '');
 const qs = c => '#/search' + (q || c ? '?' + new URLSearchParams({...(q?{q}:{}), ...(c?{cat:c}:{})}) : '');
 return `<div class="page"><h1>제품 검색</h1>
 ${params.get('fail') ? '<div class="card warn small">붙여넣은 링크와 일치하는 제품을 찾지 못했어요. 제품명으로 검색해 보세요.</div>' : ''}
 <form data-form="search" class="searchbox" role="search"><input type="search" name="q" value="${esc(q)}" maxlength="100" enterkeyhint="search" autocomplete="off" placeholder="제품명 또는 제조사" aria-label="제품명 또는 제조사"><input type="hidden" name="cat" value="${esc(cat)}"><button class="btn">검색</button></form>
 <nav class="chips mt" aria-label="종류">${['', ...CATEGORIES].map(c => `<a class="chip ${c===cat?'on':''}" href="${qs(c)}" ${c===cat?'aria-current="true"':''}>${c||'전체'}</a>`).join('')}</nav>
 <p class="meta" role="status">${items.length}개 제품${S.children.length ? ' · 우리 아이 기준 상태 표시' : ''}</p>
 ${items.length ? `<ul class="plist">${items.map(p => productItem(p)).join('')}</ul>`
  : `<div class="card empty">${seal()}<h3>검색 결과가 없어요</h3><p>어푸 데이터에 아직 없는 제품일 수 있어요.</p><a class="btn" href="#/unregistered?name=${encodeURIComponent(q)}">이럴 땐 이렇게 확인해요</a></div>`}
 <a class="card live-entry" href="#/live${q ? '?' + new URLSearchParams({q:q.slice(0,50)}) : ''}"><span class="badge s-info">베타</span><strong>실제 쿠팡 상품에서 찾기</strong><span class="meta">쿠팡 상품을 찾아 식품안전나라 원재료명과 아이 알레르기 항목을 비교해요</span></a>
 <p class="hint">데이터 기준일 ${DATA_DATE}. 목록에 없는 제품은 대조할 수 없어요.</p></div>`;
};

screens.candidates = id => {
 const ids = own(BUNDLES, id);
 if (!ids) return screens.search(null, new URLSearchParams('fail=1'));
 return `<div class="page"><div class="crumb"><a href="#/home">‹ 홈</a></div><h1>어떤 제품인가요?</h1>
 <p class="lead">붙여넣은 링크가 묶음·옵션 상품이에요. 제품명과 제조사를 확인하고 대조할 제품을 골라 주세요.</p>
 <ul class="plist">${ids.map(pid => productItem(productById(pid))).join('')}</ul>
 <p class="hint">찾는 제품이 없으면 <a href="#/search">제품명으로 검색</a>해 주세요.</p></div>`;
};

screens.unregistered = (_, params) => `<div class="page"><div class="crumb"><a href="#/search">‹ 검색</a></div>
 <div class="card"><span class="badge s-unreg">미등록</span><h1 class="mt">아직 대조할 수 없는 제품이에요</h1>
 <p>${params.get('name') ? `‘${esc(params.get('name'))}’은(는) ` : ''}어푸 데이터에 없어 자녀 기준 대조를 할 수 없어요. <strong>결과가 없다는 것은 안전하다는 뜻이 아니에요.</strong></p>
 <h3 class="mt">이렇게 확인해 보세요</h3><ul><li>제품명·제조사를 다시 확인해 검색해 보세요.</li><li>포장지의 원재료명과 알레르기 표시, 혼입 가능성 문구를 직접 읽어 주세요.</li><li>식품안전나라에서 회수·판매중지 공지를 확인할 수 있어요.</li></ul>
 <div class="stack mt"><a class="btn" href="#/search">다시 검색</a><a class="btn ghost" href="https://www.foodsafetykorea.go.kr" target="_blank" rel="noopener noreferrer">식품안전나라 열기 ↗</a></div></div></div>`;

screens.product = pid => {
 const p = productById(pid);
 if (!p) return screens.unregistered(null, new URLSearchParams());
 remember(pid);
 const rc = recallOf(pid);
 const rows = S.children.map(c => ({c, r:compareChild(p, c)}));
 const anyHit = rows.some(x => x.r.key === 'match' || x.r.key === 'may');
 const alts = anyHit ? alternativesFor(p, S.children) : [];
 const st = overall(pid);
 const labeled = [...p.contains.map(a => [a,'함유']), ...p.may.map(a => [a,'혼입 가능성'])];
 return `<div class="page"><div class="crumb"><a href="#/search">‹ 검색</a></div>
 <div class="product-head"><div class="thumb" aria-hidden="true">${ICONS[p.category]}</div><div><h1>${esc(p.name)}</h1><p class="meta mb0">${esc(p.maker)} · ${p.category} · ${p.stage}개월 이상</p></div></div>
 <div class="summary ${STATUS[st].cls}" role="status"><strong>${STATUS[st].label}</strong><span class="small">${S.children.length ? `등록한 자녀 ${S.children.length}명 기준` : '자녀를 등록하면 아이 기준으로 대조해요'}</span></div>
 <div class="row"><button type="button" class="btn ghost sm fav-btn" data-act="fav" data-pid="${p.id}" aria-pressed="${isFav(p.id)}">${isFav(p.id) ? '♥ 관심 제품' : '♡ 관심 제품 저장'}</button>${anyHit ? `<a class="btn ghost sm" href="#/alternatives/${p.id}">대안 제품 ${alts.length}개</a>` : ''}</div>
 ${rc ? `<div class="recall-banner" role="alert"><span class="badge s-recall">${esc(rc.type)}</span><h3 class="mt">${esc(rc.type)} 정보가 있어요</h3><p class="small mb0">${esc(rc.title)}</p>
  <dl class="kv"><dt>대상</dt><dd>${esc(rc.lot)}</dd><dt>공고일</dt><dd>${rc.date}</dd><dt>기관</dt><dd>${esc(rc.agency)}</dd></dl><p class="small mt mb0">갖고 있는 제품의 제조일자·소비기한이 대상과 같은지 확인하세요.</p></div>` : ''}
 <section class="card mt"><h2>자녀별 대조</h2><div class="stack">${rows.length ? rows.map(({c, r}) => `<div class="child-card st-${r.key}"><div class="avatar" aria-hidden="true">${esc(c.alias[0])}</div><div><div class="row"><strong>${esc(c.alias)}</strong><span class="meta">${ageText(c)}</span>${badge(r.key)}</div><p class="small mb0">${esc(r.text)}</p></div></div>`).join('')
  : `<p class="muted mb0">등록된 자녀가 없어 대조하지 않았어요.</p><a class="btn block mt" href="#/kid-new">자녀 등록하기</a>`}</div></section>
 <section class="card"><h2>포장지 알레르기 표시</h2>${p.label !== 'provided' ? '<p class="muted mb0">이 제품은 알레르기 표시 정보가 부족해 대조하지 않았어요. 추정하지 않습니다.</p>'
  : labeled.length ? `<ul class="labels">${labeled.map(([a, f]) => { const who = S.children.filter(c => c.allergens.includes(a)).map(c => c.alias); return `<li><span><strong>${a}</strong> <span class="meta">${f}</span></span>${who.length ? `<span class="badge ${f==='함유'?'s-match':'s-may'}">${esc(who.join(', '))}</span>` : ''}</li>`; }).join('')}</ul>`
  : '<p class="muted mb0">어푸가 관리하는 26종 중 제품 정보에서 확인된 성분이 없어요. 정보가 없다는 것이 안전을 뜻하지는 않아요.</p>'}
  <p class="hint">출처: 가상 데이터 · 확인일 ${p.checked[1]} · 데이터 기준일 ${DATA_DATE}</p></section>
 <section class="card"><h2>회수·판매중지</h2>${rc ? `<p class="mb0">${badge('recall')} 위 안내를 확인해 주세요.</p>` : '<p class="mb0">이 제품과 연결된 회수·판매중지 정보가 없어요.</p><p class="hint mb0">정보가 없다는 것이 안전을 뜻하지는 않아요.</p>'}</section>
 <section class="card soft"><h2>다시 확인할 항목</h2><ul class="mb0 small"><li>받은 제품 포장지의 원재료명·알레르기 표시와 혼입 가능성 문구를 직접 확인하세요.</li><li>온라인 정보와 실제 포장이 다를 수 있어요. 제조일자·소비기한도 확인하세요.</li>${rows.some(x => x.r.key === 'na') ? '<li>직접 등록한 알레르기 항목은 원재료명을 직접 읽어 확인하세요.</li>' : ''}<li>섭취 가능 여부는 자녀 주치의와 상의하세요.</li></ul></section>
 ${disclaimer()}</div>`;
};

screens.alternatives = pid => {
 const p = productById(pid);
 if (!p) return screens.unregistered(null, new URLSearchParams());
 const alts = alternativesFor(p, S.children);
 const customs = [...new Set(S.children.flatMap(c => c.custom))];
 return `<div class="page"><div class="crumb"><a href="#/product/${p.id}">‹ ${esc(p.name)}</a></div><h1>대안 제품</h1>
 <p class="lead">같은 종류(${p.category}) 중 <strong>등록한 모든 자녀</strong> 기준으로 함유·혼입 가능성 표시가 없고 회수되지 않은 제품이에요. 월령이 가까운 순서예요.</p>
 <div class="card warn small">이 목록은 안전을 보증하지 않아요. 구매·섭취 전 포장지를 직접 확인하세요.${customs.length ? ` ${esc(customs.join(', '))}은(는) 직접 등록 항목이라 대조하지 못했어요.` : ''}</div>
 ${alts.length ? `<ul class="plist">${alts.map(q => productItem(q)).join('')}</ul>` : `<div class="card empty">${seal()}<h3>조건에 맞는 제품이 없어요</h3><p>모든 자녀 기준을 동시에 만족하는 같은 종류 제품을 찾지 못했어요.</p></div>`}</div>`;
};

screens.favorites = (_, params) => {
 if (CATALOG === 'supabase') return realFavorites(params);
 const f = params.get('f') || '';
 const filters = [['','전체'],['match','알레르기 성분 함유'],['may','혼입 주의'],['recall','회수·판매중지'],['info','확인 필요'],['na','직접 등록 항목'],['none','등록 성분 확인되지 않음']];
 const items = S.favorites.filter(x => !f || overall(x.pid) === f);
 return `<div class="page"><h1>관심 제품</h1><p class="lead">자주 사는 제품을 저장해 두고 최신 기준으로 다시 확인하세요.</p>
 ${S.favorites.length ? `<nav class="chips" aria-label="상태">${filters.map(([k, l]) => `<a class="chip ${k===f?'on':''}" href="#/favorites${k?'?f='+k:''}" ${k===f?'aria-current="true"':''}>${l}</a>`).join('')}</nav>` : ''}
 ${items.length ? `<ul class="plist">${items.map(x => productItem(productById(x.pid), ` · 저장 ${x.at}`)).join('')}</ul>`
  : `<div class="card empty">${seal()}<h3>${f ? '해당 상태의 제품이 없어요' : '저장한 제품이 없어요'}</h3><p>제품 화면에서 ♡ 관심 제품 저장을 눌러 주세요.</p><a class="btn" href="#/search">제품 검색</a></div>`}
 ${storageWarn()}${disclaimer()}</div>`;
};

screens.recalls = () => CATALOG === 'supabase' ? `<div class="page"><h1>회수·판매중지</h1><p class="lead">식품안전나라에 올라온 <strong>회수·판매중지 공고</strong>예요. 최근 50건을 보여 드려요.</p>
 <div data-load="db-recalls" data-limit="50" aria-live="polite"><p class="muted">불러오는 중…</p></div>
 <p class="hint">목록에 없다는 것이 안전을 뜻하지 않아요. 원문은 <a href="https://www.foodsafetykorea.go.kr" target="_blank" rel="noopener noreferrer">식품안전나라 ↗</a>에서 확인하세요.</p></div>`
 : `<div class="page"><h1>회수·판매중지</h1><p class="lead">식품안전나라 공고를 바탕으로 한 목록이에요. 지금은 <strong>가상 사례</strong>만 보여요.</p>
 <ul class="plist">${RECALLS.map(r => { const p = productById(r.pid); return `<li><a class="pitem" href="#/product/${p.id}"><div class="thumb" aria-hidden="true">${ICONS[p.category]}</div><div class="body"><span class="badge s-recall">${esc(r.type)}</span><strong class="mt-xs">${esc(p.name)}</strong><div class="meta">${esc(p.maker)} · ${r.date}</div><div class="meta">대상: ${esc(r.lot)}</div></div><span class="chev" aria-hidden="true">›</span></a></li>`; }).join('')}</ul>
 <p class="hint">목록에 없다는 것이 안전을 뜻하지 않아요. 원문은 <a href="https://www.foodsafetykorea.go.kr" target="_blank" rel="noopener noreferrer">식품안전나라 ↗</a>에서 확인하세요.</p></div>`;

const kidForm = (c, form) => `<form class="card" data-form="${form}" ${c ? `data-id="${esc(c.id)}"` : ''}>
 <label for="alias">별칭</label><input type="text" id="alias" name="alias" required maxlength="10" autocomplete="off" value="${esc(c?.alias || '')}" placeholder="예: 첫째, 콩이">
 <fieldset><legend>나이</legend><div class="age-grid">${[0,1,2,3,4,5,6].map(a => `<label><input type="radio" name="age" value="${a}" ${(c ? c.age : 1) === a ? 'checked' : ''}>${a}세</label>`).join('')}</div></fieldset>
 <fieldset><legend>진단받은 알레르기 항목 (26종)</legend><div class="allergen-grid">${ALLERGENS.map(a => `<label><input type="checkbox" name="allergens" value="${a}" ${c?.allergens.includes(a) ? 'checked' : ''}>${a}</label>`).join('')}</div></fieldset>
 <label for="custom">기타 알레르기 직접 등록 (선택, 쉼표로 구분)</label><input type="text" id="custom" name="custom" maxlength="60" autocomplete="off" value="${esc((c?.custom || []).join(', '))}" placeholder="예: 키위, 바나나">
 <p class="hint" role="status" data-selected-summary>${selectedSummary((c?.allergens.length || 0) + (c?.custom.length || 0))}</p>
 <p class="hint">26종 밖에서 직접 등록한 항목은 제품 정보와 자동 대조할 수 없어 ‘확인 필요’로 안내돼요. 입력한 내용은 이 기기에만 저장돼요. 의사 진단 결과를 기준으로 선택하세요.</p>
 <div class="form-actions"><a class="btn ghost" href="#/kids">취소</a><button class="btn">저장</button></div></form>`;

screens.kids = () => `<div class="page"><h1>우리 아이</h1><p class="lead">등록한 모든 자녀를 한 번에 대조해요. 이 기기에만 저장돼요.</p>
 ${S.children.length ? `<ul class="plist">${S.children.map(c => `<li class="pitem"><div class="thumb" aria-hidden="true">${esc(c.alias[0])}</div><div class="body"><strong>${esc(c.alias)} <span class="meta">${ageText(c)}</span></strong><div class="meta">${esc(allergyText(c))}</div></div>
  <div class="row"><a class="btn ghost sm" href="#/kid-edit/${esc(c.id)}" aria-label="${esc(c.alias)} 수정">수정</a><button type="button" class="btn ghost sm" data-act="del-kid" data-id="${esc(c.id)}" aria-label="${esc(c.alias)} 삭제">삭제</button></div></li>`).join('')}</ul>`
  : `<div class="card empty">${seal()}<h3>등록된 자녀가 없어요</h3><p>알레르기 항목을 등록하면 아이 기준으로 대조해요.</p></div>`}
 ${S.children.length < MAX_CHILDREN ? '<a class="btn block mt" href="#/kid-new">+ 자녀 추가</a>' : ''}
 <section class="card mt"><h2>이 기기의 데이터</h2><p class="small muted">자녀 정보·관심 제품·최근 확인 기록은 이 브라우저에만 있어요. 공용 기기라면 사용 후 지워 주세요.</p><button type="button" class="btn ghost block" data-act="wipe">모든 데이터 지우기</button></section>
 ${storageWarn()}</div>`;

screens['kid-new'] = () => S.children.length >= MAX_CHILDREN ? screens.kids()
 : `<div class="page"><div class="crumb"><a href="#/kids">‹ 우리 아이</a></div><h1>자녀 등록</h1>${kidForm(null, 'kid-new')}</div>`;
screens['kid-edit'] = id => {
 const c = S.children.find(x => x.id === id);
 return c ? `<div class="page"><div class="crumb"><a href="#/kids">‹ 우리 아이</a></div><h1>${esc(c.alias)} 정보 수정</h1>${kidForm(c, 'kid-edit')}</div>` : screens.kids();
};


// ---------- 실제 쿠팡 검색 (베타) — 서버 API 필요. 자녀 정보는 서버로 보내지 않고 이 브라우저에서만 비교한다 ----------
const LIVE_KEY = 'ahpu-app-live-v1';
const LIVE = {items:new Map(), candidates:new Map()};
try { for (const it of JSON.parse(sessionStorage.getItem(LIVE_KEY) || '[]')) if (it && typeof it.productId === 'string') LIVE.items.set(it.productId, it); } catch { /* 저장 불가 */ }
const saveLive = () => { try { sessionStorage.setItem(LIVE_KEY, JSON.stringify([...LIVE.items.values()].slice(-30))); } catch { /* 저장 불가 */ } };
const won = n => typeof n === 'number' ? n.toLocaleString('ko-KR') + '원' : '';
const httpsUrl = u => typeof u === 'string' && /^https:\/\//i.test(u) ? u : '';
const sourceBadge = src => src === 'live' ? '<span class="badge s-none">실제 데이터</span>' : '<span class="badge s-may">모의 데이터 · 키 연결 전</span>';
async function api(path) {
 let res;
 try { res = await fetch(path, {headers:{Accept:'application/json'}}); } catch { throw new Error('서버에 연결하지 못했어요. 인터넷 연결을 확인하고 다시 시도해 주세요.'); }
 if (!(res.headers.get('content-type') || '').includes('application/json')) throw new Error('이 주소에서는 실제 검색을 쓸 수 없어요(서버 API가 없는 배포).');
 const data = await res.json();
 if (!res.ok) throw new Error(data.error || '요청에 실패했어요.');
 return data;
}
const liveNotice = '<div class="card warn small"><strong>베타 · 실제 데이터 연동 시험 중</strong><br>쿠팡 상품과 식품안전나라 원재료 보고 자료를 이어 보여줘요. 원재료명에서 단어를 찾는 것이며 <strong>알레르기 표시나 혼입 가능성 판정이 아니에요.</strong> 반드시 실제 포장지를 확인하세요.</div>';
const liveThumb = it => httpsUrl(it.image) ? `<div class="thumb"><img src="${esc(it.image)}" alt="" loading="lazy" referrerpolicy="no-referrer"></div>` : '<div class="thumb" aria-hidden="true">🛒</div>';

screens.live = (pid, params) => {
 if (pid) return liveItem(pid);
 const q = params.get('q') || '';
 return `<div class="page"><div class="crumb"><a href="#/search">‹ 검색</a></div><h1>실제 쿠팡 검색 <span class="badge s-info">베타</span></h1>${liveNotice}
 <form data-form="live-search" class="searchbox" role="search"><input type="search" name="q" value="${esc(q)}" required maxlength="50" enterkeyhint="search" autocomplete="off" placeholder="예: 쌀과자, 아기 치즈" aria-label="쿠팡 상품 검색"><button class="btn">검색</button></form>
 ${q ? `<div id="live-results" class="mt" data-load="live-search" data-q="${esc(q)}" aria-live="polite"><p class="muted">불러오는 중…</p></div>` : '<p class="hint mt">검색어를 입력하면 쿠팡 파트너스 API로 상품을 찾아요.</p>'}</div>`;
};
function liveItem(pid) {
 const it = LIVE.items.get(pid);
 if (!it) return `<div class="page"><div class="card"><h2>상품 정보를 다시 불러와 주세요</h2><p>검색 결과가 지워졌어요. 다시 검색해서 상품을 골라 주세요.</p><a class="btn block" href="#/live">실제 쿠팡 검색</a></div></div>`;
 const url = httpsUrl(it.url);
 return `<div class="page"><div class="crumb"><a href="#/live">‹ 실제 쿠팡 검색</a></div>
 <div class="product-head">${liveThumb(it)}<div><h1>${esc(it.name)}</h1><p class="meta">${esc(it.category || '')}${it.price != null ? ' · ' + won(it.price) : ''}${it.isRocket ? ' · 로켓배송' : ''}</p>${sourceBadge(it.source)}</div></div>
 ${liveNotice}
 <section class="card"><h2>1. 같은 제품 고르기</h2><p class="small muted">이름이 서로 달라 자동으로 연결하지 않아요. 제품명·제조사를 보고 같은 제품을 골라 주세요.</p><div id="live-materials" data-load="live-materials" data-pid="${esc(pid)}" aria-live="polite"><p class="muted">식품안전나라 원재료 자료를 찾는 중…</p></div></section>
 <section class="card" id="live-analysis"><h2>2. 아이 기준 원재료 확인</h2><p class="muted mb0">위에서 제품을 고르면 여기에 표시돼요.</p></section>
 <section class="card">${url ? `<a class="btn block" href="${esc(url)}" target="_blank" rel="noopener noreferrer sponsored">쿠팡에서 보기 ↗</a>` : '<button class="btn block" disabled>모의 데이터라 구매 링크가 없어요</button>'}<p class="hint mb0">${esc(it.disclosure || '')}</p></section></div>`;
}
const loaders = {
 'live-search': async el => {
  const data = await api('/api/coupang/search?q=' + encodeURIComponent(el.dataset.q));
  for (const it of data.items) LIVE.items.set(String(it.productId), {...it, productId:String(it.productId), source:data.meta.source, disclosure:data.meta.disclosure});
  saveLive();
  return `<p class="meta">${data.items.length}개 ${sourceBadge(data.meta.source)}</p>` + (data.items.length
   ? `<ul class="plist">${data.items.map(it => `<li><a class="pitem" href="#/live/${encodeURIComponent(it.productId)}">${liveThumb(it)}<div class="body"><strong>${esc(it.name)}</strong><div class="meta">${esc(it.category || '')}${it.price != null ? ' · ' + won(it.price) : ''}</div></div><span class="chev" aria-hidden="true">›</span></a></li>`).join('')}</ul><p class="hint">${esc(data.meta.disclosure)}</p>`
   : `<div class="card empty">${seal()}<h3>검색 결과가 없어요</h3></div>`);
 },
 'live-materials': async el => {
  const it = LIVE.items.get(el.dataset.pid);
  const data = await api('/api/materials/search?q=' + encodeURIComponent(it.name));
  LIVE.candidates.set(el.dataset.pid, data.items);
  const head = `<p class="meta">검색어 ‘${esc(data.meta.searchTerm)}’ · 식품안전나라 품목제조보고(원재료) ${sourceBadge(data.meta.source)}</p>`;
  if (!data.items.length) return head + '<div class="card soft mb0"><span class="badge s-info">확인 필요</span><p class="mt mb0">같은 이름의 원재료 자료를 찾지 못해 <strong>대조할 수 없어요.</strong> 포장지의 원재료명과 알레르기 표시를 직접 확인해 주세요.</p></div>';
  return head + `<ul class="labels">${data.items.map((m, i) => `<li><div><strong>${esc(m.name)}</strong><div class="meta">${esc(m.maker || '제조사 정보 없음')} · ${esc(m.foodType || '유형 정보 없음')} · 변경일 ${esc(m.changedAt || m.reportedAt || '—')}</div></div><button type="button" class="btn ghost sm" data-act="pick-material" data-pid="${esc(el.dataset.pid)}" data-i="${i}">이 제품이 맞아요</button></li>`).join('')}</ul>`;
 }
};
async function hydrate() {
 for (const el of document.querySelectorAll('[data-load]')) {
  const fn = own(loaders, el.dataset.load); el.removeAttribute('data-load');
  if (!fn) continue;
  try { const html = await fn(el); if (el.isConnected) el.innerHTML = html; }
  catch (err) { if (el.isConnected) el.innerHTML = `<div class="card warn small mb0">${esc(err.message)}</div>`; }
 }
}
// ---------- 실제 제품(Supabase) 검색·상세 ----------
const realNotice = '<div class="card soft small">식품안전나라 공개 자료에서 정리한 <strong>영유아·어린이 제품</strong>이에요. 포장지 알레르기 표시는 아직 검증 전이라 <strong>원재료명에서 단어를 찾아</strong> 아이 항목과 대조해요.</div>';
const realLiveEntry = q => `<a class="card live-entry" href="#/live${q ? '?' + new URLSearchParams({q:q.slice(0,50)}) : ''}"><span class="badge s-info">베타</span><strong>실제 쿠팡 상품에서 찾기</strong><span class="meta">쿠팡 상품을 찾아 식품안전나라 원재료명과 아이 알레르기 항목을 비교해요</span></a>`;
const realMeta = p => [p.manufacturer || '제조사 정보 없음', p.foodType, p.capacity].filter(Boolean).map(esc).join(' · ');
function realSearch(params) {
 const q = (params.get('q') || '').slice(0, 100);
 return `<div class="page"><h1>제품 검색</h1>${realNotice}
 <form data-form="search" class="searchbox mt" role="search"><input type="search" name="q" value="${esc(q)}" maxlength="100" enterkeyhint="search" autocomplete="off" placeholder="제품명 또는 제조사" aria-label="제품명 또는 제조사"><button class="btn">검색</button></form>
 ${q.trim() ? `<div class="mt" data-load="db-search" data-q="${esc(q)}" aria-live="polite"><p class="muted">불러오는 중…</p></div>` : '<p class="hint mt">제품명이나 제조사를 입력해 주세요. 띄어 쓴 단어는 모두 들어 있는 제품을 찾아요.</p>'}
 ${realLiveEntry(q)}</div>`;
}
screens.item = id => `<div class="page"><div class="crumb"><a href="#/search">‹ 검색</a></div>
 <div data-load="db-product" data-id="${esc(id || '')}" aria-live="polite"><p class="muted">제품 정보를 불러오는 중…</p></div></div>`;
loaders['db-search'] = async el => {
 const data = await api('/api/products?' + new URLSearchParams({q:el.dataset.q}));
 if (!data.items.length) return `<div class="card empty">${seal()}<h3>검색 결과가 없어요</h3><p>어푸 데이터에 아직 없는 제품일 수 있어요. 다른 이름이나 제조사로도 찾아보세요.</p><a class="btn" href="#/unregistered?name=${encodeURIComponent(el.dataset.q)}">이럴 땐 이렇게 확인해요</a></div>`;
 return `<p class="meta" role="status">${data.items.length}개 제품${data.items.length >= 30 ? ' · 앞의 30개만 보여요. 검색어를 더 자세히 입력해 보세요' : ''}</p>
 <ul class="plist">${data.items.map(p => `<li><a class="pitem" href="#/item/${encodeURIComponent(p.id)}"><div class="thumb" aria-hidden="true">🍼</div><div class="body"><strong>${esc(p.name)}</strong><div class="meta">${realMeta(p)}</div>${p.categories.length ? `<div class="meta">${p.categories.map(esc).join(' · ')}</div>` : ''}</div><span class="chev" aria-hidden="true">›</span></a></li>`).join('')}</ul>`;
};
loaders['db-product'] = async el => {
 const data = await api('/api/products/' + encodeURIComponent(el.dataset.id));
 const p = data.product, label = p.allergyLabel || {};
 document.title = `${p.name} · 어푸`;
 if (isReal(p.id)) remember(p.id, p.name);
 const {cards, raw} = compareMaterials(p.rawMaterials);
 const labelHtml = label.text
  ? `<p class="raw small">${esc(label.text)}</p><p class="hint mb0">HACCP 자료의 표시 원문이에요. <strong>어푸가 검증하지 않았어요.</strong>${label.kind === '없음' ? ' ‘없음’으로 적혀 있어도 혼입 가능성이나 표시 누락이 있을 수 있어 안전하다는 뜻이 아니에요.' : ''} 실제 포장지 표시를 확인하세요.</p>`
  : '<p class="muted mb0">이 제품은 알레르기 표시 자료가 없어요. <strong>정보가 없다는 것은 안전하다는 뜻이 아니에요.</strong> 포장지를 직접 확인하세요.</p>';
 const banner = data.safety.status === 'records-found' ? `<div class="recall-banner" role="alert"><span class="badge s-recall">회수·판매중지</span><h3 class="mt">이 제품의 회수·판매중지 공고가 있어요</h3><p class="small mb0">아래 ‘회수·판매중지’에서 제조일자·소비기한을 갖고 계신 제품과 비교해 주세요.</p></div>` : '';
 return `${banner}<div class="product-head"><div class="thumb" aria-hidden="true">🍼</div><div><h1>${esc(p.name)}</h1><p class="meta mb0">${realMeta(p)}</p>${p.categories.length ? `<p class="meta mb0">${p.categories.map(esc).join(' · ')}</p>` : ''}<p class="mt-xs mb0"><span class="badge s-info">실제 데이터 · 알레르기 표시 미검증</span></p></div></div>
 <div class="row mt"><button type="button" class="btn ghost sm fav-btn" data-act="fav" data-pid="${esc(p.id)}" data-name="${esc(p.name)}" aria-pressed="${isFav(p.id)}">${isFav(p.id) ? '♥ 관심 제품' : '♡ 관심 제품 저장'}</button></div>
 <section class="card mt"><h2>아이 기준 원재료 확인</h2>${p.rawMaterials ? `<div class="stack">${cards}</div><h3 class="mt">원재료명</h3><p class="raw small">${raw}</p>`
  : '<div class="card soft mb0"><span class="badge s-info">확인 필요</span><p class="mt mb0">원재료 정보가 없어 <strong>대조할 수 없어요.</strong> 포장지의 원재료명과 알레르기 표시를 직접 확인해 주세요.</p></div>'}</section>
 <section class="card"><h2>포장지 알레르기 표시</h2>${labelHtml}</section>
 ${realSafetyHtml(data.safety)}
 <section class="card soft"><h2>제품 정보</h2><dl class="kv"><dt>품목제조보고번호</dt><dd>${esc(p.reportNumber || '—')}</dd><dt>업체 인허가번호</dt><dd>${esc(p.licenseNumber || '—')}</dd><dt>바코드</dt><dd>${esc(p.barcodes.join(', ') || '—')}</dd><dt>최종 변경일</dt><dd>${esc(p.changedOn || p.reportedOn || '—')}</dd><dt>자료</dt><dd>${esc(p.originSource || '—')}${p.haccpLinked && p.originSource !== 'HACCP' ? ' + HACCP' : ''}</dd></dl></section>
 <p class="disclaimer">출처: 식품안전나라 공개 자료(품목제조보고·HACCP)를 어푸가 정리한 값이에요. 제조사가 보고한 원재료라 지금 판매 중인 포장과 다를 수 있고, 복합원재료의 하위 성분이나 혼입 가능성은 들어 있지 않아요. 원재료명에서 찾지 못했다고 들어 있지 않다는 뜻은 아니에요. 자녀 정보는 이 브라우저 안에서만 비교했어요. 섭취 가능 여부는 주치의와 상의하세요.</p>`;
};

// ---------- 실제 회수·판매중지(식품안전나라 I0490) ----------
const FSK = '<a href="https://www.foodsafetykorea.go.kr" target="_blank" rel="noopener noreferrer">식품안전나라 ↗</a>';
const dateOnly = t => String(t || '').slice(0, 10);
const syncedText = at => at ? `${new Date(at).toLocaleString('ko-KR', {timeZone:'Asia/Seoul', dateStyle:'medium', timeStyle:'short'})} 기준` : '';
const MATCHED = {report_number:'품목제조보고번호', license_number:'업체 인허가번호', barcode:'바코드', name:'제품명', manufacturer:'업체명'};
function recallDetails(e) {
 const rows = [['회수 사유', e.reason], ['회수 등급', e.grade], ['제조일자', e.manufactured], ['소비기한', e.expiry], ['포장 단위', e.packageUnit], ['회수 방법', e.action], ['품목제조보고번호', e.reportNumber], ['바코드', e.barcode], ['업체 연락처', e.phone]]
  .filter(([, v]) => v);
 return `<dl class="kv">${rows.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('')}</dl>`;
}
function recallItem(e) {
 const confirmed = e.products.filter(p => p.match === 'confirmed'), cand = e.products.filter(p => p.match === 'candidate');
 const plink = p => `<a href="#/item/${encodeURIComponent(p.id)}">${esc(p.name)}</a>`;
 return `<li class="card"><div class="row"><span class="badge s-recall">회수·판매중지</span>${e.grade ? `<span class="badge s-info">${esc(e.grade)}</span>` : ''}</div>
  <strong class="mt-xs">${esc(e.name)}</strong><div class="meta">${esc(e.manufacturer || '업체 정보 없음')} · 공고 ${esc(dateOnly(e.publishedAt) || '—')}</div>
  ${e.reason ? `<p class="small mb0">${esc(e.reason)}</p>` : ''}
  ${confirmed.length ? `<p class="small mb0">어푸 제품: ${confirmed.map(plink).join(', ')}</p>` : ''}
  ${cand.length ? `<p class="small mb0 muted">이름이 같은 어푸 제품(같은 제품인지 확인 필요): ${cand.map(plink).join(', ')}</p>` : ''}
  <details class="mt-xs"><summary class="small">자세히</summary>${recallDetails(e)}</details></li>`;
}
loaders['db-recalls'] = async el => {
 const data = await api('/api/recalls');
 const limit = Number(el.dataset.limit) || 50;
 if (!data.recalls?.connected) return `<p class="mb0"><span class="badge s-info">아직 연결 전</span> 회수·판매중지 정보를 아직 받아 오지 않았어요. ${FSK}에서 직접 확인해 주세요.</p>`;
 if (!data.items.length) return `<p class="muted mb0">받아 온 공고가 없어요. ${FSK}에서도 확인해 주세요.</p>`;
 return `<ul class="stack plain">${data.items.slice(0, limit).map(recallItem).join('')}</ul><p class="hint mb0">식품안전나라 회수·판매중지 공고 · ${esc(syncedText(data.recalls.lastSyncedAt))}</p>`;
};
function realSafetyHtml(s) {
 const head = '<h2>회수·판매중지</h2>';
 if (s.status === 'not-connected') return `<section class="card">${head}<p class="mb0"><span class="badge s-info">아직 연결 전</span> ${esc(s.coverage)}</p><a class="btn ghost block mt" href="https://www.foodsafetykorea.go.kr" target="_blank" rel="noopener noreferrer">식품안전나라 열기 ↗</a></section>`;
 const item = e => `<li class="card soft"><strong>${esc(e.name)}</strong><div class="meta">${esc(e.manufacturer || '업체 정보 없음')} · 공고 ${esc(dateOnly(e.publishedAt) || '—')}</div>
  <p class="small mb0">일치한 항목: ${e.matchedBy.map(k => MATCHED[k] || k).map(esc).join(', ') || '—'}</p>${recallDetails(e)}</li>`;
 const found = s.events.length
  ? `<p><span class="badge s-recall">공고 있음</span> 식별번호가 같은 회수·판매중지 공고 ${s.events.length}건이에요. <strong>제조일자·소비기한이 갖고 계신 제품과 같은지</strong> 확인하고, 같으면 드시지 말고 구입처에 반품해 주세요.</p><ul class="stack plain">${s.events.map(item).join('')}</ul>`
  : '<p class="mb0">이 제품과 식별번호가 같은 회수·판매중지 공고는 찾지 못했어요.</p><p class="hint">찾지 못했다고 안전하다는 뜻은 아니에요.</p>';
 const cand = s.candidates.length
  ? `<h3 class="mt">이름이 같은 공고 ${s.candidates.length}건 <span class="badge s-may">같은 제품인지 확인 필요</span></h3><p class="small">제품명·업체명은 같지만 품목제조보고번호로 확인되지 않았어요. 포장지의 보고번호와 비교해 주세요.</p><ul class="stack plain">${s.candidates.map(item).join('')}</ul>`
  : '';
 return `<section class="card">${head}${found}${cand}<p class="hint mb0">식품안전나라 회수·판매중지 공고 · ${esc(syncedText(s.lastSyncedAt))} · 원문은 ${FSK}</p></section>`;
}
// ---------- 실제 제품 관심 목록·최근 확인 ----------
// 이 기기에는 제품 id·저장일·이름(불러오기 실패 시 표시용)만 두고, 화면을 열 때마다 서버에서 최신 원재료를 받아 아이 기준으로 다시 대조한다.
const REAL_STATUS = {
 match:{label:'원재료명에서 발견', cls:'s-match', rank:4},
 may:{label:'원재료 정보 불완전', cls:'s-may', rank:3},
 info:{label:'원재료명에서 찾지 못함', cls:'s-info', rank:2},
 nodata:{label:'원재료 정보 없음', cls:'s-info', rank:1},
 nokid:{label:'자녀 미등록 · 대조 안 함', cls:'s-info', rank:0},
 gone:{label:'데이터에서 찾지 못함', cls:'s-unreg', rank:0}
};
/** 등록한 모든 자녀 중 가장 주의가 필요한 원재료 대조 결과. 판정이 아니라 다시 확인할 단서다. */
function realStatus(rawMaterials) {
 const text = String(rawMaterials || '');
 if (!text.trim()) return 'nodata';
 if (!S.children.length) return 'nokid';
 if (S.children.some(c => findAllergenMentions(text, c.allergens, c.custom).length)) return 'match';
 return findCompositeIngredients(text).length ? 'may' : 'info';
}
const realBadge = key => `<span class="badge ${REAL_STATUS[key].cls}">${REAL_STATUS[key].label}</span>`;
const realList = (list, f = '', showAt = false) => `<div class="mt" data-load="db-list" data-ids="${esc(list.map(x => x.pid).join(','))}" data-f="${esc(f)}"${showAt ? ' data-show-at="1"' : ''} aria-live="polite">
 <ul class="plist">${list.map(x => `<li><a class="pitem" href="#/item/${encodeURIComponent(x.pid)}"><div class="thumb" aria-hidden="true">🍼</div><div class="body"><strong>${esc(x.name || '제품')}</strong><div class="meta">불러오는 중…</div></div><span class="chev" aria-hidden="true">›</span></a></li>`).join('')}</ul></div>`;
function realFavorites(params) {
 const favs = mine(S.favorites);
 const f = own(REAL_STATUS, params.get('f') || '') ? params.get('f') : '';
 const filters = [['','전체'],['match','원재료명에서 발견'],['may','원재료 정보 불완전'],['info','원재료명에서 찾지 못함'],['nodata','원재료 정보 없음']];
 return `<div class="page"><h1>관심 제품</h1><p class="lead">저장한 제품을 열 때마다 최신 원재료 자료로 아이 기준을 다시 확인해요.</p>
 ${favs.length ? `<nav class="chips" aria-label="상태">${filters.map(([k, l]) => `<a class="chip ${k===f?'on':''}" href="#/favorites${k?'?f='+k:''}" ${k===f?'aria-current="true"':''}>${l}</a>`).join('')}</nav>${realList(favs, f, true)}`
  : `<div class="card empty">${seal()}<h3>저장한 제품이 없어요</h3><p>제품 화면에서 ♡ 관심 제품 저장을 눌러 주세요.</p><a class="btn" href="#/search">제품 검색</a></div>`}
 ${storageWarn()}<p class="disclaimer">상태는 식품안전나라 원재료명에서 아이 알레르기 항목 단어를 찾은 결과예요. 판정이 아니며 알레르기 표시·혼입 가능성은 들어 있지 않아요. 회수·판매중지 정보는 아직 이 목록에 반영되지 않아요. 구매·섭취 전 포장지를 확인하세요.</p></div>`;
}
loaders['db-list'] = async el => {
 const ids = el.dataset.ids.split(',').filter(isReal);
 const f = el.dataset.f || '';
 const saved = new Map([...S.favorites, ...S.history].filter(x => isReal(x.pid)).map(x => [x.pid, x]));
 const favAt = new Map(S.favorites.map(x => [x.pid, x.at]));
 const items = ids.length ? (await api('/api/products?' + new URLSearchParams({ids:ids.join(',')}))).items : [];
 const byId = new Map(items.map(p => [p.id, p]));
 const rows = ids.map(id => { const p = byId.get(id); return {id, p, st: p ? realStatus(p.rawMaterials) : 'gone'}; }).filter(r => !f || r.st === f);
 if (!rows.length) return `<div class="card empty">${seal()}<h3>해당 상태의 제품이 없어요</h3><p>다른 상태를 골라 보세요.</p></div>`;
 return `<ul class="plist">${rows.map(({id, p, st}) => {
  const at = favAt.get(id);
  const meta = p ? realMeta(p) + (at && el.dataset.showAt ? ` · 저장 ${esc(at)}` : '') : '어푸 데이터에서 빠진 제품이에요. 포장지를 직접 확인해 주세요.';
  return `<li><a class="pitem" href="#/item/${encodeURIComponent(id)}"><div class="thumb" aria-hidden="true">🍼</div><div class="body"><strong>${esc(p?.name || saved.get(id)?.name || '제품')}</strong><div class="meta">${meta}</div><div class="mt-xs">${realBadge(st)}</div></div><span class="chev" aria-hidden="true">›</span></a></li>`;
 }).join('')}</ul>`;
};

/** 원재료명 원문을 자녀별 알레르기 항목과 단어 대조한다. 판정이 아니라 다시 확인할 단서다. */
function compareMaterials(rawMaterials) {
 const text = String(rawMaterials || '');
 const composites = findCompositeIngredients(text);
 const words = [...new Set(S.children.flatMap(c => findAllergenMentions(text, c.allergens, c.custom)).map(x => x.word))].sort((a, b) => b.length - a.length);
 // 원문에서 일치 위치를 찾은 뒤 조각마다 escape한다(escape한 HTML 안에서 찾으면 엔티티가 깨질 수 있음).
 let raw = '', last = 0;
 if (words.length) for (const hit of text.matchAll(new RegExp(words.map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'giu'))) { raw += esc(text.slice(last, hit.index)) + `<mark>${esc(hit[0])}</mark>`; last = hit.index + hit[0].length; }
 raw += esc(text.slice(last));
 const card = (c, cls, label, body) => `<div class="child-card st-${cls}"><div class="avatar" aria-hidden="true">${esc(c.alias[0])}</div><div><div class="row"><strong>${esc(c.alias)}</strong><span class="badge s-${cls}">${label}</span></div><p class="small mb0">${body}</p></div></div>`;
 const cards = S.children.length ? S.children.map(c => {
  const hits = findAllergenMentions(text, c.allergens, c.custom);
  if (hits.length) return card(c, 'match', '원재료명에서 발견', hits.map(h => `${esc(h.allergen)}: ‘${esc(h.part)}’`).join(' · '));
  if (composites.length) return card(c, 'may', '원재료 정보 불완전', `원재료명에서 찾지 못했지만 하위 성분이 공개되지 않은 복합원재료(${composites.map(esc).join(', ')})가 있어 대조할 수 없어요. 포장지 알레르기 표시를 꼭 확인하세요.`);
  return card(c, 'info', '원재료명에서 찾지 못함', '찾지 못했다고 들어 있지 않다는 뜻은 아니에요. 알레르기 표시와 혼입 가능성 문구는 포장지에서 확인하세요.');
 }).join('') : '<p class="muted mb0">등록된 자녀가 없어 비교하지 않았어요.</p><a class="btn block mt" href="#/kid-new">자녀 등록하기</a>';
 return {cards, raw};
}
function analysisHtml(m) {
 const {cards, raw} = compareMaterials(m.rawMaterials);
 return `<h2>2. 아이 기준 원재료 확인</h2><div class="stack">${cards}</div>
 <dl class="kv mt"><dt>선택한 제품</dt><dd>${esc(m.name)} (${esc(m.maker || '제조사 정보 없음')})</dd><dt>품목제조번호</dt><dd>${esc(m.reportNo || '—')}</dd><dt>최종 변경일</dt><dd>${esc(m.changedAt || m.reportedAt || '—')}</dd></dl>
 <h3 class="mt">원재료명</h3><p class="raw small">${raw}</p>
 <p class="disclaimer">출처: 식품안전나라 품목제조보고(원재료). 제조사가 보고한 원재료이며 지금 판매 중인 포장과 다를 수 있고, 복합원재료의 하위 성분이나 혼입 가능성 정보는 들어 있지 않아요. 자녀 정보는 이 브라우저 안에서만 비교했어요.</p>`;
}

// ---------- 대화상자 ----------
let pending = null;
function confirmDialog(title, text, label, fn) {
 pending = fn;
 const d = $('#dialog');
 d.innerHTML = `<h2 id="dialog-title">${title}</h2><p>${text}</p><form method="dialog" class="form-actions"><button class="btn ghost" value="cancel">취소</button><button class="btn danger" value="ok">${label}</button></form>`;
 d.onclose = () => { const f = pending; pending = null; if (d.returnValue === 'ok') f?.(); };
 d.returnValue = '';
 d.showModal();
}

// ---------- 동작 ----------
const actions = {
 fill: el => { const i = $('#q'); i.value = el.dataset.v; i.focus(); },
 fav: el => {
  const pid = el.dataset.pid, real = isReal(pid);
  if (!real && !productById(pid)) return;
  const on = !isFav(pid);
  S.favorites = on ? [{pid, at:today(), ...(real ? {name:str(el.dataset.name, 100)} : {})}, ...S.favorites] : S.favorites.filter(f => f.pid !== pid);
  save(); toast(on ? '관심 제품에 저장했어요' : '관심 제품에서 뺐어요');
  // 실제 제품 상세는 다시 불러오지 않고 버튼만 바꾼다(서버 요청을 아낀다).
  if (real) { el.setAttribute('aria-pressed', String(on)); el.textContent = on ? '♥ 관심 제품' : '♡ 관심 제품 저장'; } else route();
 },
 'del-kid': el => {
  const c = S.children.find(x => x.id === el.dataset.id); if (!c) return;
  confirmDialog('프로필 삭제', `${esc(c.alias)}의 정보를 삭제할까요? 삭제하면 이 자녀 기준 대조가 사라지고 되돌릴 수 없어요.`, '삭제', () => {
   S.children = S.children.filter(x => x.id !== c.id); save(); toast('삭제했어요'); route();
  });
 },
 'pick-material': el => {
  const m = (LIVE.candidates.get(el.dataset.pid) || [])[Number(el.dataset.i)]; if (!m) return;
  const box = $('#live-analysis'); box.innerHTML = analysisHtml(m); box.scrollIntoView({block:'start'}); box.querySelector('h2')?.setAttribute('tabindex', '-1'); box.querySelector('h2')?.focus({preventScroll:true});
 },
 wipe: () => confirmDialog('모든 데이터 지우기', '자녀 정보, 관심 제품, 최근 확인 기록과 동의 내역을 이 기기에서 모두 지워요. 되돌릴 수 없어요.', '모두 지우기', () => {
  S = blank(); LIVE.items.clear(); try { localStorage.removeItem(STORE_KEY); sessionStorage.removeItem(LIVE_KEY); } catch { /* 저장 불가 환경 */ }
  toast('모두 지웠어요'); go('/welcome');
 })
};

function childFrom(fd, id) {
 return {id, alias:String(fd.get('alias') || '').trim().slice(0,10), age:Math.min(6, Math.max(0, Number(fd.get('age')) || 0)),
  allergens:fd.getAll('allergens').filter(a => ALLERGENS.includes(a)),
  custom:String(fd.get('custom') || '').split(/[,，]/).map(s => s.trim().slice(0,20)).filter(Boolean).slice(0,5)};
}
const forms = {
 consent: () => { S.consent = true; save(); go(S.children.length ? '/home' : '/kid-new'); },
 'kid-new': fd => {
  const c = childFrom(fd, uid('k'));
  if (!c.alias) return toast('별칭을 입력해 주세요');
  if (S.children.length >= MAX_CHILDREN) return toast(`자녀는 ${MAX_CHILDREN}명까지 등록할 수 있어요`);
  S.children.push(c); save(); toast('저장했어요'); go(S.history.length ? '/kids' : '/home');
 },
 'kid-edit': (fd, f) => {
  const i = S.children.findIndex(c => c.id === f.dataset.id); if (i < 0) return go('/kids');
  const c = childFrom(fd, f.dataset.id); if (!c.alias) return toast('별칭을 입력해 주세요');
  S.children[i] = c; save(); toast('수정했어요'); go('/kids');
 },
 lookup: fd => {
  const r = parseLookup(fd.get('q'));
  if (r.kind === 'query') return go('/search?' + new URLSearchParams({q:r.q}));
  // 실제 제품 모드에서는 쿠팡 링크를 가상 카탈로그와 맞추지 않는다(가상 제품으로 연결되면 오해를 준다).
  if (CATALOG === 'supabase' && r.kind !== 'invalid' && r.kind !== 'not-coupang') { toast('쿠팡 링크는 ‘실제 쿠팡 검색’에서 상품명으로 찾아 주세요'); return go('/live'); }
  if (r.kind === 'product') return go('/product/' + r.pid);
  if (r.kind === 'bundle') return go('/candidates/' + r.id);
  if (r.kind === 'invalid') return toast('링크 형식을 확인해 주세요');
  if (r.kind === 'not-coupang') return toast('쿠팡 상품 링크만 지원해요. 제품명으로 검색해 보세요.');
  go('/search?fail=1');
 },
 search: fd => go('/search?' + new URLSearchParams([...fd].filter(([, v]) => v))),
 'live-search': fd => { const q = String(fd.get('q') || '').trim().slice(0, 50); if (q) go('/live?' + new URLSearchParams({q})); }
};

document.addEventListener('click', e => {
 const el = e.target.closest('[data-act]');
 const act = el && own(actions, el.dataset.act);
 if (act) { e.preventDefault(); act(el, e); }
});
const refreshSelectedSummary = e => {
 const f = e.target.closest?.('form'); const out = f?.querySelector('[data-selected-summary]'); if (!out) return;
 const custom = String(f.elements.custom?.value || '').split(/[,，]/).map(s => s.trim()).filter(Boolean).slice(0, 5).length;
 out.textContent = selectedSummary(f.querySelectorAll('input[name="allergens"]:checked').length + custom);
};
document.addEventListener('input', refreshSelectedSummary);
document.addEventListener('change', refreshSelectedSummary);
document.addEventListener('submit', e => {
 const f = e.target.closest('form[data-form]'); if (!f) return;
 e.preventDefault();
 own(forms, f.dataset.form)?.(new FormData(f), f);
});

// ---------- 라우터 ----------
function route() {
 const {name, args:[a], params} = parseHash(location.hash, 'home');
 let key = own(screens, name) ? name : 'home';
 if (!S.consent) key = 'welcome';
 else if (key === 'welcome') key = 'home';
 $('#main').innerHTML = screens[key](a, params);
 const tab = own(TAB_OF, key);
 for (const n of document.querySelectorAll('[data-tab]')) {
  if (n.dataset.tab === tab) n.setAttribute('aria-current', 'page'); else n.removeAttribute('aria-current');
 }
 document.body.dataset.screen = key;
 hydrate();
 document.title = `${$('#main h1')?.textContent || '홈'} · 어푸`;
}
let lastPath = location.hash.split('?')[0];
window.addEventListener('hashchange', () => {
 if ($('#dialog').open) $('#dialog').close();
 route();
 const p = location.hash.split('?')[0];
 if (p !== lastPath) { window.scrollTo(0, 0); $('#main').focus({preventScroll:true}); }
 lastPath = p;
});
// 서버가 실제 제품 데이터(Supabase)를 쓰는지 먼저 확인하고 첫 화면을 그린다(가상 제품이 잠깐 보였다 바뀌지 않게).
// 서버 API가 없거나 실패하면 가상 카탈로그 그대로 둔다. 응답이 늦으면 가상 화면을 먼저 그리고, 실제 데이터로 확인되면 다시 그린다.
let routed = false;
const firstRoute = () => { if (!routed) { routed = true; route(); } };
const statusTimer = setTimeout(firstRoute, 1500);
fetch('/api/status', {headers:{Accept:'application/json'}}).then(r => r.ok ? r.json() : null).then(st => {
 if (st?.provider !== 'supabase') return;
 CATALOG = 'supabase';
 const note = document.querySelector('.data-note');
 if (note) note.innerHTML = `제품은 <strong>식품안전나라 공개 자료</strong>예요. 알레르기 표시는 검증 전이고, 회수 화면은 ${st.recalls?.connected ? '<strong>식품안전나라 회수·판매중지 공고</strong>예요' : '아직 <strong>연결 전</strong>이에요'}. 포장지를 꼭 확인하세요.`;
 if (routed && ['search', 'home', 'favorites', 'recalls'].includes(document.body.dataset.screen)) route();
}).catch(() => {}).finally(() => { clearTimeout(statusTimer); firstRoute(); });
