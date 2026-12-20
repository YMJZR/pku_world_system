/* =========================================================
   我在哪一圈？——北大世界体系地图
   app.js：交互地图、详情面板、透镜切换、权重实验室、流动性时间轴
   ========================================================= */
(function () {
  'use strict';

  var DATA = window.ATLAS_DATA;
  if (!DATA) { console.error('ATLAS_DATA 未加载'); return; }

  var CX = 480, CY = 480;
  var TIERS = ['core', 'semi', 'periphery'];
  var DIMS = ['M', 'A', 'I', 'S', 'R'];
  var RING_R = { core: 130, semi: 232, periphery: 340 };
  var RING_LABEL_R = { core: 64, semi: 190, periphery: 298 };
  var RIM_R = 418;
  var REDUCED = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

  /* ---------------- state ---------------- */
  var state = {
    layer: 'world',
    lens: 'composite',
    filter: 'featured',
    selected: null,
    hover: null,
    customWeights: null,
    layout: null,
    mobilityTrack: 'world',
    mobilityStop: 3,
    labWeights: { M: 25, A: 15, I: 30, S: 15, R: 15 },
    three: ['M', 'I', 'S'],
    threeSelected: null
  };

  var deepLink = null;
  try {
    var params = new URLSearchParams(window.location.search);
    var qLayer = params.get('layer');
    if (qLayer === 'pku' || qLayer === 'world') state.layer = qLayer;
    var qLens = params.get('lens');
    if (qLens && (qLens === 'custom' || DATA.lenses[qLens])) state.lens = qLens;
    var qFilter = params.get('filter');
    if (qFilter) state.filter = qFilter;
    else state.filter = state.layer === 'world' ? 'featured' : 'all';
    if (params.get('node')) deepLink = { kind: 'node', id: params.get('node') };
    else if (params.get('link')) deepLink = { kind: 'link', id: params.get('link') };
  } catch (e) { /* URLSearchParams 不可用时忽略 */ }

  /* ---------------- tiny helpers ---------------- */
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function q(sel, root) { return (root || document).querySelector(sel); }
  function qa(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function polar(angle, r, cx, cy) {
    var rad = angle * Math.PI / 180;
    return { x: (cx === undefined ? CX : cx) + r * Math.sin(rad), y: (cy === undefined ? CY : cy) - r * Math.cos(rad) };
  }
  function fmt(n, d) { return (Number(n) + 1e-9).toFixed(d === undefined ? 2 : d); }
  function clamp(n, a, b) { return Math.max(a, Math.min(b, n)); }
  function easeInOutCubic(t) { return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; }
  function layerData(layer) { return layer === 'world' ? DATA.world : DATA.pku; }
  function tierName(t) { return DATA.tiers[t].name; }
  function tierColor(t) { return DATA.tiers[t].color; }
  function dotRadius(t) { return t === 'core' ? 6.2 : (t === 'semi' ? 5.8 : 5.4); }
  function findNode(layer, id) {
    if (layer === 'pku' && id === 'me') return DATA.pku.me;
    var list = layer === 'world' ? DATA.world.nodes : DATA.pku.nodes;
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    return null;
  }
  function nodeName(layer, id) {
    if (id === 'me') return '我';
    var n = findNode(layer, id);
    return n ? n.name : id;
  }
  function findLink(layer, id) {
    var list = layerData(layer).links;
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    return null;
  }
  function linkLayer(id) { return findLink('pku', id) ? 'pku' : (findLink('world', id) ? 'world' : null); }
  function estimateTextWidth(text, fontSize) {
    var w = 0;
    Array.from(String(text)).forEach(function (ch) {
      w += /[\u2e80-\u9fff\uff00-\uffef]/.test(ch) ? fontSize * 1.02 : fontSize * 0.56;
    });
    return w;
  }

  /* ---------------- scoring ---------------- */
  function weightsFor(lensKey) {
    if (lensKey === 'custom') return state.customWeights || DATA.lenses.custom.weights;
    return DATA.lenses.composite.weights;
  }
  function computeScore(node, lensKey) {
    if (!node || !node.scores) return null;
    if (DIMS.indexOf(lensKey) !== -1) return node.scores[lensKey];
    var w = weightsFor(lensKey), total = 0;
    DIMS.forEach(function (k) { total += w[k]; });
    if (!total) return 0;
    var s = 0;
    DIMS.forEach(function (k) { s += w[k] * node.scores[k]; });
    return s / total;
  }
  function tierOfScore(score) {
    if (score >= DATA.cutoffs.core - 1e-9) return 'core';
    if (score >= DATA.cutoffs.semi - 1e-9) return 'semi';
    return 'periphery';
  }
  function tierOfNode(layer, data) {
    if (layer === 'world') return data.tier;
    return tierOfScore(computeScore(data, state.lens));
  }
  function lensName(key) {
    if (key === 'custom') return '自定义权重';
    return DATA.lenses[key] ? DATA.lenses[key].name : key;
  }
  function weightsText(w) {
    var total = 0;
    DIMS.forEach(function (k) { total += w[k]; });
    if (!total) total = 1;
    return DIMS.map(function (k) { return DATA.dims[k].short + ' ' + Math.round(w[k] / total * 100) + '%'; }).join(' · ');
  }
  function defaultWeightsSentence() {
    var w = DATA.lenses.composite.weights;
    return DIMS.map(function (k) { return DATA.dims[k].name + ' ' + Math.round(w[k] * 100) + '%'; }).join(' · ');
  }

  /* ---------------- layout ---------------- */
  function assignLanes(list) {
    var groups = { core: [], semi: [], periphery: [] };
    list.forEach(function (e) { groups[e.tier].push(e); });
    TIERS.forEach(function (t) {
      var arr = groups[t].slice().sort(function (a, b) { return a.angle - b.angle; });
      var n = arr.length;
      if (!n) return;
      var cut = n - 1, maxGap = -1;
      for (var i = 0; i < n; i++) {
        var j = (i + 1) % n;
        var gap = (arr[j].angle - arr[i].angle + 360) % 360;
        if (gap > maxGap) { maxGap = gap; cut = i; }
      }
      var laneCount = n >= 9 ? 3 : (n >= 4 ? 2 : 1);
      for (var k = 0; k < n; k++) {
        var e = arr[(cut + 1 + k) % n];
        e.lane = k % laneCount;
        e.labelOffset = 11 + e.lane * 12;
      }
    });
  }
  function radiusForPku(tier, score) {
    var s = clamp(score, 1, 5);
    if (tier === 'core') {
      var t = clamp((s - DATA.cutoffs.core) / (5 - DATA.cutoffs.core), 0, 1);
      return 146 - 58 * t;            // 88（最高分）… 146（刚过 4.20）
    }
    if (tier === 'semi') {
      var t2 = clamp((s - DATA.cutoffs.semi) / (DATA.cutoffs.core - DATA.cutoffs.semi), 0, 1);
      return 262 - 74 * t2;           // 188（半边缘最高分）… 262（刚过 3.55）
    }
    var t3 = clamp((s - 3.0) / (DATA.cutoffs.semi - 3.0), 0, 1);
    return 364 - 66 * t3;             // 298（边缘最高分）… 364（最低分）
  }

  function buildLayout(layer) {
    var nodes = {};
    var list = layer === 'world' ? DATA.world.nodes : DATA.pku.nodes;
    var entries = list.map(function (n) {
      var tier, score = null, r;
      if (layer === 'world') { tier = n.tier; r = RING_R[tier]; }
      else { score = computeScore(n, state.lens); tier = tierOfScore(score); r = radiusForPku(tier, score); }
      var p = polar(n.angle, r);
      return { id: n.id, data: n, angle: n.angle, r: r, x: p.x, y: p.y, tier: tier, score: score };
    });
    assignLanes(entries);
    entries.forEach(function (e) { nodes[e.id] = e; });
    return { layer: layer, nodes: nodes, list: list };
  }

  /* ---------------- link geometry ---------------- */
  function isDirected(link) {
    var types = layerData(state.layer).linkTypes;
    var t = types[link.type];
    if (!t) return true;
    return link.directed !== undefined ? link.directed : t.directed;
  }
  function linkGeom(from, to, directed, opt) {
    opt = opt || {};
    var ax = from.x, ay = from.y, bx = to.x, by = to.y;
    var dx = bx - ax, dy = by - ay;
    var len = Math.sqrt(dx * dx + dy * dy) || 1;
    var mx = (ax + bx) / 2, my = (ay + by) / 2;
    var nx = -dy / len, ny = dx / len;
    if (nx * (CX - mx) + ny * (CY - my) < 0) { nx = -nx; ny = -ny; }
    var bend = opt.bend !== undefined ? opt.bend : clamp(len * 0.13, 10, 72);
    var qx = mx + nx * bend, qy = my + ny * bend;
    var trimA = opt.trimA !== undefined ? opt.trimA : (dotRadius(from.tier) + 3);
    var trimB = opt.trimB !== undefined ? opt.trimB : (dotRadius(to.tier) + (directed ? 6 : 3));
    var u1x = qx - ax, u1y = qy - ay, u1l = Math.sqrt(u1x * u1x + u1y * u1y) || 1;
    var u2x = bx - qx, u2y = by - qy, u2l = Math.sqrt(u2x * u2x + u2y * u2y) || 1;
    var sx = ax + (u1x / u1l) * trimA, sy = ay + (u1y / u1l) * trimA;
    var ex = bx - (u2x / u2l) * trimB, ey = by - (u2y / u2l) * trimB;
    var lx = 0.25 * sx + 0.5 * qx + 0.25 * ex;
    var ly = 0.25 * sy + 0.5 * qy + 0.25 * ey;
    return {
      d: 'M' + sx.toFixed(1) + ',' + sy.toFixed(1) + ' Q' + qx.toFixed(1) + ',' + qy.toFixed(1) + ' ' + ex.toFixed(1) + ',' + ey.toFixed(1),
      x: lx, y: ly
    };
  }

  /* ---------------- DOM refs ---------------- */
  var atlasShell, svg, defs, bgLayer, linksLayer, personLayer, nodesLayer, detailPanel, lensBar, filterBar, meToggle, mapPlateLabel, mapHint, mapCaveat, mapLegend, toastEl;
  var linkEls = new Map();
  var nodeEls = new Map();
  var personLineEl = null;
  var toastTimer = null;
  var mobilityEls = null;

  function toast(msg) {
    if (!toastEl) return;
    toastEl.textContent = msg;
    toastEl.classList.add('is-show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.classList.remove('is-show'); }, 2800);
  }

  /* =========================================================
     SVG map rendering
     ========================================================= */
  function buildDefs() {
    var ld = layerData(state.layer), html = '';
    Object.keys(ld.linkTypes).forEach(function (k) {
      var t = ld.linkTypes[k];
      html += '<marker id="arrow-' + state.layer + '-' + k + '" viewBox="0 0 10 10" refX="8.6" refY="5" markerWidth="8" markerHeight="8" orient="auto" markerUnits="userSpaceOnUse">' +
        '<path d="M0,0 L10,5 L0,10 Z" fill="' + t.color + '"/></marker>';
    });
    if (state.layer === 'pku') {
      html += '<marker id="arrow-pku-person" viewBox="0 0 10 10" refX="8.6" refY="5" markerWidth="7" markerHeight="7" orient="auto" markerUnits="userSpaceOnUse">' +
        '<path d="M0,0 L10,5 L0,10 Z" fill="#9A7420"/></marker>';
    }
    defs.innerHTML = html;
  }

  function buildBgHTML() {
    var ld = layerData(state.layer), html = '';
    // rings: outer → inner
    html += '<circle class="ring-bg ring-peri" cx="' + CX + '" cy="' + CY + '" r="390"/>';
    html += '<circle class="ring-bg ring-semi" cx="' + CX + '" cy="' + CY + '" r="286"/>';
    html += '<circle class="ring-bg ring-core" cx="' + CX + '" cy="' + CY + '" r="168"/>';
    // boundaries
    html += '<circle cx="' + CX + '" cy="' + CY + '" r="390" fill="none" stroke="rgba(27,31,42,.36)" stroke-width="1.2"/>';
    html += '<circle cx="' + CX + '" cy="' + CY + '" r="286" fill="none" stroke="#FBF8F1" stroke-width="2.2"/>';
    html += '<circle cx="' + CX + '" cy="' + CY + '" r="168" fill="none" stroke="#FBF8F1" stroke-width="2.2"/>';
    // guide circles
    [56, 200, 310, 366].forEach(function (r) {
      html += '<circle class="ring-grid" cx="' + CX + '" cy="' + CY + '" r="' + r + '"/>';
    });
    // rim ticks
    for (var a = 0; a < 360; a += 15) {
      var p1 = polar(a, 392), p2 = polar(a, a % 45 === 0 ? 401 : 397);
      html += '<line class="rim-tick" x1="' + p1.x.toFixed(1) + '" y1="' + p1.y.toFixed(1) + '" x2="' + p2.x.toFixed(1) + '" y2="' + p2.y.toFixed(1) + '"/>';
    }
    // ring labels
    var la = ld.ringLabelAngle;
    TIERS.forEach(function (t) {
      var p = polar(la, RING_LABEL_R[t]);
      html += '<text class="ring-name" x="' + p.x.toFixed(1) + '" y="' + p.y.toFixed(1) + '" text-anchor="middle" dominant-baseline="middle">' + DATA.tiers[t].name + '</text>';
      html += '<text class="ring-name-en" x="' + p.x.toFixed(1) + '" y="' + (p.y + 14).toFixed(1) + '" text-anchor="middle" dominant-baseline="middle">' + DATA.tiers[t].en + '</text>';
    });
    // rim labels (PKU sectors)
    (ld.rimLabels || []).forEach(function (rl) {
      var p = polar(rl.angle, RIM_R);
      var t1 = polar(rl.angle, 393), t2 = polar(rl.angle, 405);
      html += '<line class="rim-tick" x1="' + t1.x.toFixed(1) + '" y1="' + t1.y.toFixed(1) + '" x2="' + t2.x.toFixed(1) + '" y2="' + t2.y.toFixed(1) + '"/>';
      html += '<text class="rim-label" x="' + p.x.toFixed(1) + '" y="' + p.y.toFixed(1) + '" text-anchor="middle" dominant-baseline="middle">' + esc(rl.text) + '</text>';
    });
    // center mark
    html += '<g class="center-mark">' +
      '<circle class="center-disc" cx="' + CX + '" cy="' + CY + '" r="34"/>' +
      '<circle class="center-inner" cx="' + CX + '" cy="' + CY + '" r="29"/>' +
      '<text class="center-name" x="' + CX + '" y="' + (CY + 2) + '" text-anchor="middle">燕园</text>' +
      '<text class="center-sub" x="' + CX + '" y="' + (CY + 15) + '" text-anchor="middle">39.99°N · 116.31°E</text>' +
      '</g>';
    // compass
    html += '<g class="compass" transform="translate(886,86)" aria-hidden="true">' +
      '<line x1="0" y1="26" x2="0" y2="-20"/>' +
      '<path class="compass-arrow" d="M0,-30 L6,-12 L0,-17 L-6,-12 Z"/>' +
      '<text class="compass-n" x="0" y="40" text-anchor="middle">N</text>' +
      '</g>';
    return html;
  }

  function nodeDisplayName(id, data) {
    if (id === 'me') return '我 · 法语学习者';
    return state.layer === 'world' ? data.name : (data.short || data.name);
  }

  function buildNodes() {
    var layout = state.layout, html = '';
    var order = Object.keys(layout.nodes);
    order.forEach(function (id) {
      var e = layout.nodes[id], data = e.data;
      var isMe = id === 'me';
      var display = nodeDisplayName(id, data);
      var t = DATA.tiers[e.tier];
      var cls = 'node node-' + e.tier + (isMe ? ' node-me' : '') + (id === 'cn' && state.layer === 'world' ? ' node-cn' : '');
      html += '<g class="' + cls + '" data-id="' + id + '" transform="translate(' + e.x.toFixed(1) + ',' + e.y.toFixed(1) + ')" tabindex="0" role="button" aria-label="' + esc(display + '，' + t.name) + '">';
      html += '<title>' + esc(display + ' · ' + t.name) + '</title>';
      if (isMe) {
        html += '<circle class="node-halo" r="15" cx="0" cy="0"/>';
        html += '<circle class="node-ring" r="13" cx="0" cy="0"/>';
        html += '<path class="node-shape" d="M0,-8 L8,0 L0,8 L-8,0 Z"/>';
        html += '<text class="node-label" x="-14" y="0.5" text-anchor="end" dominant-baseline="middle">' + esc(display) + '</text>';
      } else {
        var r = dotRadius(e.tier);
        var off = e.labelOffset || 16;
        var lx = off * Math.sin(e.angle * Math.PI / 180);
        var ly = -off * Math.cos(e.angle * Math.PI / 180);
        var small = Array.from(display).length > 4 ? ' is-small' : '';
        html += '<circle class="node-halo" r="' + (r + 8).toFixed(1) + '" cx="0" cy="0"/>';
        if (id === 'cn' && state.layer === 'world') {
          html += '<circle class="node-extra" r="' + (r + 4.5).toFixed(1) + '" cx="0" cy="0"/>';
        }
        html += '<circle class="node-dot" r="' + r + '" cx="0" cy="0" style="fill:' + t.color + '"/>';
        html += '<text class="node-label' + small + '" x="' + lx.toFixed(1) + '" y="' + ly.toFixed(1) + '" text-anchor="middle" dominant-baseline="middle">' + esc(display) + '</text>';
      }
      html += '</g>';
    });
    nodesLayer.innerHTML = html;
    nodeEls.clear();
    qa('.node', nodesLayer).forEach(function (el) {
      var id = el.dataset.id;
      var e = layout.nodes[id];
      nodeEls.set(id, {
        el: el,
        dot: el.querySelector('.node-dot'),
        shape: el.querySelector('.node-shape'),
        halo: el.querySelector('.node-halo'),
        label: el.querySelector('.node-label'),
        title: el.querySelector('title'),
        isMe: id === 'me',
        display: nodeDisplayName(id, e.data)
      });
    });
  }

  function buildLinks() {
    var ld = layerData(state.layer);
    var html = '';
    ld.links.forEach(function (l) {
      var t = ld.linkTypes[l.type];
      var dir = isDirected(l);
      var dash = t.dash ? ' stroke-dasharray="' + t.dash + '"' : '';
      var marker = dir ? ' marker-end="url(#arrow-' + state.layer + '-' + l.type + ')"' : '';
      html += '<g class="link" data-id="' + l.id + '" tabindex="0" role="button" aria-label="' + esc(t.name + '：' + l.label) + '">' +
        '<title>' + esc(t.name + '：' + l.label) + '</title>' +
        '<path class="link-hit"/>' +
        '<path class="link-line" style="stroke:' + t.color + '"' + dash + marker + '/>' +
        '<g class="link-label"><rect x="0" y="-10" height="20" rx="3" ry="3"/><text text-anchor="middle" dominant-baseline="middle" y="0.5">' + esc(l.label) + '</text></g>' +
        '</g>';
    });
    linksLayer.innerHTML = html;
    linkEls.clear();
    qa('.link', linksLayer).forEach(function (el) {
      var id = el.dataset.id;
      var data = findLink(state.layer, id);
      var type = ld.linkTypes[data.type];
      var rect = el.querySelector('.link-label rect');
      var w = estimateTextWidth(data.label, 11) + 18;
      rect.setAttribute('x', (-w / 2).toFixed(1));
      rect.setAttribute('width', w.toFixed(1));
      linkEls.set(id, {
        el: el, line: el.querySelector('.link-line'), hit: el.querySelector('.link-hit'),
        labelG: el.querySelector('.link-label'), rect: rect, text: el.querySelector('.link-label text'),
        width: w, data: data, type: type, baseShowLabel: false
      });
    });
    updateLinkGeometry(state.layout);
  }

  function updateLinkGeometry(layout) {
    linkEls.forEach(function (le) {
      var a = layout.nodes[le.data.from], b = layout.nodes[le.data.to];
      if (!a || !b) return;
      var g = linkGeom(a, b, isDirected(le.data));
      le.line.setAttribute('d', g.d);
      le.hit.setAttribute('d', g.d);
      le.labelG.setAttribute('transform', 'translate(' + g.x.toFixed(1) + ',' + g.y.toFixed(1) + ')');
    });
  }

  function buildPerson() {
    personLineEl = null;
    if (state.layer === 'pku' && state.layout.nodes.me) {
      personLayer.innerHTML = '<path class="person-line" marker-end="url(#arrow-pku-person)"/>';
      personLineEl = personLayer.querySelector('.person-line');
      updatePersonGeometry(state.layout);
    } else {
      personLayer.innerHTML = '';
    }
  }
  function updatePersonGeometry(layout) {
    if (!personLineEl) return;
    var me = layout.nodes.me, ias = layout.nodes.ias;
    if (!me || !ias) return;
    var g = linkGeom(me, ias, true, { trimA: 13, trimB: dotRadius(ias.tier) + 6, bend: 16 });
    personLineEl.setAttribute('d', g.d);
  }

  /* ---------------- filter & highlight ---------------- */
  function linkVisible(data) {
    if (state.filter === 'all') return true;
    if (state.filter === 'featured') return state.layer === 'world' ? !!data.featured : true;
    return data.type === state.filter;
  }
  function applyFilter() {
    linkEls.forEach(function (le) {
      var visible = linkVisible(le.data);
      le.el.classList.toggle('is-hidden', !visible);
      // 关系名称默认不铺满画面；悬停或选中某条连线时再显示，避免标签互相遮挡。
      le.baseShowLabel = false;
      le.el.classList.remove('show-label');
    });
  }
  function applyHighlight() {
    nodeEls.forEach(function (ne) { ne.el.classList.remove('is-dim', 'is-selected'); });
    linkEls.forEach(function (le) {
      le.el.classList.remove('is-dim', 'is-active');
      le.el.classList.toggle('show-label', !!le.baseShowLabel);
    });
    if (personLineEl) personLineEl.classList.remove('is-active');
    if (!state.layout) return;

    if (state.selected && (state.selected.kind === 'node' || state.selected.kind === 'me')) {
      var selId = state.selected.kind === 'me' ? 'me' : state.selected.id;
      var sne = nodeEls.get(selId);
      if (sne) sne.el.classList.add('is-selected');
    }

    var active = state.hover || state.selected;
    if (!active) return;

    if (active.kind === 'node' || active.kind === 'me') {
      var focusId = active.kind === 'me' ? 'me' : active.id;
      var neighbors = {};
      neighbors[focusId] = true;
      var connected = [];
      linkEls.forEach(function (le) {
        if (le.el.classList.contains('is-hidden')) return;
        if (le.data.from === focusId || le.data.to === focusId) {
          connected.push(le);
          neighbors[le.data.from === focusId ? le.data.to : le.data.from] = true;
        }
      });
      if (focusId === 'me') {
        neighbors.ias = true; neighbors.sfl = true;
        if (personLineEl) personLineEl.classList.add('is-active');
      }
      nodeEls.forEach(function (ne, id) {
        if (!neighbors[id]) ne.el.classList.add('is-dim');
      });
      linkEls.forEach(function (le) {
        if (le.el.classList.contains('is-hidden')) return;
        if (connected.indexOf(le) !== -1) {
          le.el.classList.add('is-active');
        } else {
          le.el.classList.add('is-dim');
        }
      });
    } else if (active.kind === 'link') {
      var target = linkEls.get(active.id);
      if (!target) return;
      var ends = {};
      ends[target.data.from] = true; ends[target.data.to] = true;
      nodeEls.forEach(function (ne, id) {
        if (!ends[id]) ne.el.classList.add('is-dim');
      });
      linkEls.forEach(function (le) {
        if (le.el.classList.contains('is-hidden')) return;
        if (le === target) {
          le.el.classList.add('is-active');
          le.el.classList.add('show-label');
        } else {
          le.el.classList.add('is-dim');
        }
      });
    }
  }

  /* ---------------- legend, filter bar, toolbar ---------------- */
  function renderLegend() {
    var ld = layerData(state.layer), html = '';
    html += '<div class="legend-group"><span class="legend-title">层</span>';
    TIERS.forEach(function (t) {
      html += '<span class="legend-item"><i class="legend-swatch" style="background:' + DATA.tiers[t].color + '"></i>' + DATA.tiers[t].name + '</span>';
    });
    if (state.layer === 'pku') {
      html += '<span class="legend-note">同一环内：越靠内，分数越高</span>';
    }
    html += '</div><span class="legend-sep"></span><div class="legend-group"><span class="legend-title">关系</span>';
    Object.keys(ld.linkTypes).forEach(function (k) {
      var t = ld.linkTypes[k];
      var style = t.dash && t.dash.indexOf('2') === 0 ? 'dotted' : (t.dash ? 'dashed' : 'solid');
      html += '<span class="legend-item"><i class="legend-line" style="color:' + t.color + ';border-top-style:' + style + '"></i>' + esc(t.name) + '</span>';
    });
    html += '</div>';
    mapLegend.innerHTML = html;
  }

  function renderFilterBar() {
    var ld = layerData(state.layer), opts = [], html = '';
    if (state.layer === 'world') {
      opts.push({ key: 'featured', name: '精选' });
      Object.keys(ld.linkTypes).forEach(function (k) { opts.push({ key: k, name: ld.linkTypes[k].name, color: ld.linkTypes[k].color }); });
      opts.push({ key: 'all', name: '全部' });
    } else {
      opts.push({ key: 'all', name: '全部' });
      Object.keys(ld.linkTypes).forEach(function (k) { opts.push({ key: k, name: ld.linkTypes[k].name, color: ld.linkTypes[k].color }); });
    }
    var valid = opts.some(function (o) { return o.key === state.filter; });
    if (!valid) state.filter = state.layer === 'world' ? 'featured' : 'all';
    html += '<span class="filter-label">筛选</span>';
    opts.forEach(function (o) {
      html += '<button class="filter-chip' + (state.filter === o.key ? ' is-active' : '') + '" type="button" data-filter="' + o.key + '">' +
        (o.color ? '<i style="background:' + o.color + '"></i>' : '') + esc(o.name) + '</button>';
    });
    if (state.layer === 'world') {
      var fc = ld.links.filter(function (l) { return l.featured; }).length;
      html += '<span class="filter-note">精选 = 用于课堂讲解的 ' + fc + ' 条关系；其余可按类型展开</span>';
    } else {
      html += '<span class="filter-note">实线 = 官方报道 / 学科建制；虚线 = 结构性观察（仅保留强关系）</span>';
    }
    filterBar.innerHTML = html;
  }

  function renderLensBar() {
    var keys = DATA.lensOrder.concat(['custom']);
    lensBar.innerHTML = keys.map(function (k) {
      var name = k === 'custom' ? (state.customWeights ? '自定义权重' : '自定义') : DATA.lenses[k].short;
      var title = k === 'custom' ? '在“方法与证据”里拖动五个滑块，设定自己的权重' : DATA.lenses[k].desc;
      return '<button class="lens-pill' + (k === 'custom' ? ' is-custom' : '') + (state.lens === k ? ' is-active' : '') + '" type="button" data-lens="' + k + '" title="' + esc(title) + '">' + esc(name) + '</button>';
    }).join('');
  }

  function syncToolbar() {
    var ld = layerData(state.layer);
    atlasShell.classList.toggle('is-world', state.layer === 'world');
    atlasShell.classList.toggle('is-pku', state.layer === 'pku');
    qa('.layer-tab').forEach(function (btn) {
      var active = btn.dataset.layer === state.layer;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    mapPlateLabel.textContent = '图版 02 · ' + ld.layerName;
    if (state.layer === 'world') {
      mapHint.textContent = '提示：悬停看关系，点击节点或连线看详情；“精选”只显示 13 条重点关系，可按类型展开全部。';
      mapCaveat.textContent = '方位 = 从燕园看出去的近似方向（已微调避免重叠）；半径 = 体系位置。阿联酋、埃塞俄比亚按“区域影响力”口径列入半边缘。';
    } else {
      mapHint.textContent = '提示：切换透镜看节点如何在环间移动；同一环内，分数越高越靠近中心；点击连线看证据。';
      mapCaveat.textContent = '默认权重（国际能见度 30%）下为 7–4–3；外院 3.52、城环 3.49、马院 3.42 紧贴边界，换透镜就会移动。';
    }
    renderLensBar();
  }

  /* ---------------- layer & lens switching ---------------- */
  function renderLayer() {
    state.layout = buildLayout(state.layer);
    buildDefs();
    bgLayer.innerHTML = buildBgHTML();
    buildNodes();
    buildLinks();
    buildPerson();
    applyFilter();
    applyHighlight();
  }

  function setLayer(layer, opts) {
    opts = opts || {};
    if (layer !== 'world' && layer !== 'pku') return;
    if (state.layer === layer && !opts.force) {
      if (opts.openNodeId) selectNode(opts.openNodeId, opts);
      else if (opts.openLinkId) selectLink(opts.openLinkId, opts);
      else if (!opts.keepPanel) {
        state.selected = null; state.hover = null;
        applyHighlight(); renderGuide();
      }
      return;
    }
    state.layer = layer;
    state.filter = layer === 'world' ? 'featured' : 'all';
    state.selected = null; state.hover = null;
    state.layout = buildLayout(layer);
    buildDefs();
    bgLayer.innerHTML = buildBgHTML();
    buildNodes();
    buildLinks();
    buildPerson();
    renderLegend();
    renderFilterBar();
    syncToolbar();
    applyFilter();
    if (opts.openNodeId) selectNode(opts.openNodeId, opts);
    else if (opts.openLinkId) selectLink(opts.openLinkId, opts);
    else {
      if (!opts.keepPanel) renderGuide();
      applyHighlight();
    }
    if (!REDUCED) {
      nodesLayer.style.opacity = '0';
      linksLayer.style.opacity = '0';
      personLayer.style.opacity = '0';
      requestAnimationFrame(function () {
        nodesLayer.style.transition = 'opacity .4s ease';
        linksLayer.style.transition = 'opacity .4s ease';
        personLayer.style.transition = 'opacity .4s ease';
        nodesLayer.style.opacity = '1';
        linksLayer.style.opacity = '1';
        personLayer.style.opacity = '1';
        setTimeout(function () {
          nodesLayer.style.transition = ''; linksLayer.style.transition = ''; personLayer.style.transition = '';
        }, 460);
      });
    }
  }

  function prepareNodeTransition(next) {
    Object.keys(next.nodes).forEach(function (id) {
      var e = next.nodes[id], ne = nodeEls.get(id);
      if (!ne) return;
      ne.el.classList.remove('node-core', 'node-semi', 'node-periphery');
      ne.el.classList.add('node-' + e.tier);
      if (ne.title) ne.title.textContent = ne.display + ' · ' + DATA.tiers[e.tier].name;
      if (ne.isMe) return;
      var r = dotRadius(e.tier);
      ne.dot.setAttribute('r', r.toFixed(1));
      ne.dot.style.fill = DATA.tiers[e.tier].color;
      ne.halo.setAttribute('r', (r + 8).toFixed(1));
      var off = e.labelOffset || 16;
      var lx = off * Math.sin(e.angle * Math.PI / 180);
      var ly = -off * Math.cos(e.angle * Math.PI / 180);
      ne.label.setAttribute('x', lx.toFixed(1));
      ne.label.setAttribute('y', ly.toFixed(1));
      ne.label.setAttribute('class', 'node-label' + (Array.from(ne.display).length > 4 ? ' is-small' : ''));
    });
  }

  function finishLensAnimation(next) {
    state.layout = next;
    applyHighlight();
    refreshPanel();
  }

  function animateLayout(oldLayout, nextLayout) {
    if (REDUCED || !oldLayout) {
      // 无动画：直接落到最终位置
      Object.keys(nextLayout.nodes).forEach(function (id) {
        var e = nextLayout.nodes[id], ne = nodeEls.get(id);
        if (ne) ne.el.setAttribute('transform', 'translate(' + e.x.toFixed(1) + ',' + e.y.toFixed(1) + ')');
      });
      updateLinkGeometry(nextLayout);
      updatePersonGeometry(nextLayout);
      buildPerson();
      finishLensAnimation(nextLayout);
      return;
    }
    prepareNodeTransition(nextLayout);
    var duration = 700, startTime = null;
    function frame(now) {
      if (startTime === null) startTime = now;
      var t = clamp((now - startTime) / duration, 0, 1);
      var e = easeInOutCubic(t);
      var cur = { layer: 'pku', nodes: {} };
      Object.keys(nextLayout.nodes).forEach(function (id) {
        var a = oldLayout.nodes[id] || nextLayout.nodes[id];
        var b = nextLayout.nodes[id];
        var r = a.r + (b.r - a.r) * e;
        var p = polar(b.angle, r);
        var ce = {};
        Object.keys(b).forEach(function (k) { ce[k] = b[k]; });
        ce.r = r; ce.x = p.x; ce.y = p.y;
        cur.nodes[id] = ce;
        var ne = nodeEls.get(id);
        if (ne) ne.el.setAttribute('transform', 'translate(' + p.x.toFixed(1) + ',' + p.y.toFixed(1) + ')');
      });
      updateLinkGeometry(cur);
      updatePersonGeometry(cur);
      if (t < 1) requestAnimationFrame(frame);
      else finishLensAnimation(nextLayout);
    }
    requestAnimationFrame(frame);
  }

  function setLens(key, opts) {
    opts = opts || {};
    if (key !== 'custom' && !DATA.lenses[key]) return;
    if (state.lens === key) { renderLensBar(); return; }
    state.lens = key;
    renderLensBar();
    if (state.layer !== 'pku') return;
    var oldLayout = state.layout;
    var nextLayout = buildLayout('pku');
    animateLayout(oldLayout, nextLayout);
  }

  function setFilter(key) {
    state.filter = key;
    renderFilterBar();
    if (state.selected && state.selected.kind === 'link') {
      var le = linkEls.get(state.selected.id);
      if (!le || !linkVisible(le.data)) {
        state.selected = null;
        applyFilter();
        applyHighlight();
        renderGuide();
        return;
      }
    }
    applyFilter();
    applyHighlight();
  }

  function resetAll() {
    state.layer = 'world';
    state.lens = 'composite';
    state.filter = 'featured';
    state.selected = null;
    state.hover = null;
    state.customWeights = null;
    DATA.lenses.custom.weights = { M: 0.25, A: 0.15, I: 0.30, S: 0.15, R: 0.15 };
    state.layout = buildLayout('world');
    buildDefs();
    bgLayer.innerHTML = buildBgHTML();
    buildNodes();
    buildLinks();
    buildPerson();
    renderLegend();
    renderFilterBar();
    syncToolbar();
    applyFilter();
    applyHighlight();
    renderGuide();
    toast('已回到初始视图：现实世界 · 精选关系');
  }

  /* =========================================================
     Detail panel
     ========================================================= */
  function radarSVG(scores) {
    var cx = 96, cy = 86, R = 48;
    var keys = DIMS;
    var pts = keys.map(function (k, i) {
      var a = (-90 + i * 72) * Math.PI / 180;
      return { x: cx + R * Math.cos(a), y: cy + R * Math.sin(a), a: a, k: k };
    });
    var html = '<svg class="radar-svg" viewBox="0 0 190 172" role="img" aria-label="五维得分雷达图">';
    [0.25, 0.5, 0.75, 1].forEach(function (f) {
      var p = pts.map(function (pt) { return (cx + R * f * Math.cos(pt.a)).toFixed(1) + ',' + (cy + R * f * Math.sin(pt.a)).toFixed(1); }).join(' ');
      html += '<polygon class="radar-grid" points="' + p + '"/>';
    });
    pts.forEach(function (pt) {
      html += '<line class="radar-axis" x1="' + cx + '" y1="' + cy + '" x2="' + pt.x.toFixed(1) + '" y2="' + pt.y.toFixed(1) + '"/>';
    });
    var area = pts.map(function (pt) {
      var v = scores[pt.k] / 5;
      return (cx + R * v * Math.cos(pt.a)).toFixed(1) + ',' + (cy + R * v * Math.sin(pt.a)).toFixed(1);
    }).join(' ');
    html += '<polygon class="radar-area" points="' + area + '"/>';
    pts.forEach(function (pt) {
      var v = scores[pt.k] / 5;
      html += '<circle class="radar-dot" cx="' + (cx + R * v * Math.cos(pt.a)).toFixed(1) + '" cy="' + (cy + R * v * Math.sin(pt.a)).toFixed(1) + '" r="2.2"/>';
    });
    var shortNames = { M: '市场', A: '学术', I: '国际', S: '战略', R: '资源' };
    pts.forEach(function (pt) {
      var lr = R + 14;
      var x = cx + lr * Math.cos(pt.a), y = cy + lr * Math.sin(pt.a);
      var anchor = Math.cos(pt.a) > 0.25 ? 'start' : (Math.cos(pt.a) < -0.25 ? 'end' : 'middle');
      html += '<text class="radar-label" x="' + x.toFixed(1) + '" y="' + (y + 0.5).toFixed(1) + '" text-anchor="' + anchor + '" dominant-baseline="middle">' + shortNames[pt.k] + '</text>';
    });
    html += '</svg>';
    return html;
  }

  function relationListHTML(layer, id) {
    var ld = layerData(layer);
    var rels = ld.links.filter(function (l) { return l.from === id || l.to === id; });
    if (!rels.length) return '<p class="empty-note">本图没有为这个节点画出连线——这不代表没有合作，只表示没有纳入可核验或强结构的关系。</p>';
    return '<div class="rel-list">' + rels.map(function (l) {
      var t = ld.linkTypes[l.type];
      var dir = l.directed !== undefined ? l.directed : t.directed;
      var other = l.from === id ? l.to : l.from;
      var arrow = dir ? (l.from === id ? '→' : '←') : '↔';
      return '<button class="rel-item" type="button" data-open-link="' + l.id + '">' +
        '<i class="rel-dot" style="background:' + t.color + '"></i>' +
        '<span><span class="rel-type">' + esc(t.name) + ' · ' + arrow + ' ' + esc(nodeName(layer, other)) + '</span><span class="rel-name">' + esc(l.label) + '</span></span>' +
        '<span class="rel-arrow">' + arrow + '</span>' +
        '</button>';
    }).join('') + '</div>';
  }

  function renderNodePanel() {
    var layer = state.layer, id = state.selected.id;
    var data = findNode(layer, id);
    if (!data) { renderGuide(); return; }
    var tier = tierOfNode(layer, data);
    var html = '';
    html += '<div class="panel-kicker"><span>' + (layer === 'world' ? 'NODE · 国家' : 'NODE · 燕园节点') + '</span><button class="panel-back" type="button" data-action="guide">← 返回指南</button></div>';
    html += '<div class="panel-badges"><span class="badge big badge-' + tier + '">' + tierName(tier) + '</span>';
    if (layer === 'world') {
      html += '<span class="badge badge-ghost">' + esc(data.region) + '</span>';
    } else {
      html += '<span class="badge badge-ghost">' + esc(data.sector) + '</span><span class="badge badge-ghost">' + (id === 'yenching' || id === 'ias' ? '研究生为主' : '院系 / 项目') + '</span>';
    }
    html += '</div>';
    html += '<h3 class="panel-title">' + esc(data.name) + '</h3>';
    html += '<p class="panel-en">' + esc(data.en) + (layer === 'world' ? ' · ' + esc(data.id.toUpperCase()) : '') + '</p>';
    html += '<p class="panel-role">' + esc(data.role) + '</p>';
    html += '<div class="tag-row">' + data.tags.map(function (t) { return '<span class="tag">' + esc(t) + '</span>'; }).join('') + '</div>';

    if (layer === 'world') {
      html += '<div class="panel-section"><h4>为什么在这个位置</h4><ul class="why-list">' + data.why.map(function (w) { return '<li>' + esc(w) + '</li>'; }).join('') + '</ul></div>';
      html += '<div class="panel-section"><h4>与中国的关联</h4><p class="link-desc">' + esc(data.china) + '</p></div>';
    } else {
      var score = computeScore(data, state.lens);
      var comp = computeScore(data, 'composite');
      var compTier = tierOfScore(comp);
      var cut = DATA.cutoffs;
      html += '<div class="panel-section"><h4>当前透镜的读数 <span>' + esc(lensName(state.lens)) + '</span></h4>';
      html += '<div class="score-box">' +
        '<div class="score-head"><div class="score-lens">' + esc(lensName(state.lens)) + '<small>' + (state.lens === 'custom' ? weightsText(weightsFor('custom')) : (state.lens === 'composite' ? 'DEFAULT WEIGHTS' : 'SINGLE LENS')) + '</small></div>' +
        '<div class="score-num" style="color:' + tierColor(tier) + '">' + fmt(score, 1) + '<small>/ 5</small></div></div>' +
        '<div class="score-bar"><i class="score-fill" style="width:' + clamp(score / 5 * 100, 0, 100).toFixed(1) + '%;background:' + tierColor(tier) + '"></i>' +
        '<i class="score-cut" style="left:' + (cut.semi / 5 * 100).toFixed(1) + '%"></i><i class="score-cut" style="left:' + (cut.core / 5 * 100).toFixed(1) + '%"></i></div>' +
        '<div class="score-scale"><span>1 边缘</span><span>3.55</span><span>4.20</span><span>5 中心</span></div>' +
        '<p class="score-explain">' + (state.lens === 'composite'
          ? '默认权重：' + defaultWeightsSentence() + '。'
          : (state.lens === 'custom'
            ? '自定义权重：' + weightsText(weightsFor('custom')) + '。默认综合分 ' + fmt(comp, 2) + '（' + tierName(compTier) + '）。'
            : esc(DATA.lenses[state.lens].desc) + ' 默认综合分 ' + fmt(comp, 2) + '（' + tierName(compTier) + '）。')) +
        ' 环内规则：同一环内，分数越高越靠近中心。</p></div></div>';

      html += '<div class="panel-section"><h4>五维雷达 <span>1–5 分 · 作者编码</span></h4><div class="radar-flex">' + radarSVG(data.scores) +
        '<div class="radar-list">' + DIMS.map(function (k) {
          return '<div class="radar-item"><span>' + esc(DATA.dims[k].name) + '</span><b>' + data.scores[k].toFixed(1) + '</b></div>';
        }).join('') + '</div></div></div>';

      html += '<div class="panel-section"><h4>为什么在这里</h4><ul class="why-list">' + data.why.map(function (w) { return '<li>' + esc(w) + '</li>'; }).join('') + '</ul>' +
        (data.internal ? '<p class="internal-note"><strong>内部差异提醒：</strong>' + esc(data.internal.replace(/^内部差异：/, '')) + '</p>' : '') + '</div>';
    }

    html += '<div class="panel-section"><h4>关系 <span>' + (layer === 'world' ? '资源 / 技术 / 金融 / 贸易 / 文化 / 合作' : '只画可核验或强结构的关系') + '</span></h4>' + relationListHTML(layer, id) + '</div>';

    // mirrors
    if (layer === 'world') {
      var mirrors = DATA.pku.nodes.filter(function (n) { return (n.mirror || []).indexOf(id) !== -1; });
      if (mirrors.length) {
        html += '<div class="panel-section"><h4>燕园镜像 <span>这些院系常把它当作参照</span></h4><div class="chip-row">' +
          mirrors.map(function (n) { return '<button class="chip" type="button" data-goto-layer="pku" data-open-node="' + n.id + '">' + esc(n.short || n.name) + ' ↗</button>'; }).join('') + '</div></div>';
      }
    } else if (data.mirror && data.mirror.length) {
      html += '<div class="panel-section"><h4>关联国家 <span>点击跳到世界层</span></h4><div class="chip-row">' +
        data.mirror.map(function (cid) { return '<button class="chip" type="button" data-goto-layer="world" data-open-node="' + cid + '">' + esc(nodeName('world', cid)) + ' ↗</button>'; }).join('') + '</div></div>';
    }

    if (layer === 'pku' && data.sources && data.sources.length) {
      html += '<div class="panel-section"><h4>证据与来源</h4><div class="source-list">' +
        data.sources.map(function (s) { return '<a class="source-link" href="' + esc(s.url) + '" target="_blank" rel="noopener">' + esc(s.label) + '</a>'; }).join('') + '</div></div>';
    }
    if (layer === 'world') {
      html += '<div class="panel-section"><h4>位置说明</h4><p class="empty-note">国家分层主要沿用课程讨论稿名单，并按“区域影响力”口径把阿联酋、埃塞俄比亚放在半边缘（埃塞俄比亚经济仍脆弱，半边缘身份有争议）。这里的“中心 / 半边缘 / 边缘”描述的是它在世界体系关系中的议价位置，不是对人民、文化或制度的评价。</p></div>';
    }
    detailPanel.innerHTML = html;
    detailPanel.scrollTop = 0;
  }

  function renderLinkPanel(link) {
    var layer = state.layer, ld = layerData(layer);
    var t = ld.linkTypes[link.type];
    var dir = isDirected(link);
    var from = findNode(layer, link.from), to = findNode(layer, link.to);
    var fromTier = tierOfNode(layer, from), toTier = tierOfNode(layer, to);
    var evidence = layer === 'world' ? '课堂示意' : (link.evidence || '结构性观察');
    var official = evidence === '官方报道' || evidence === '官方信息';
    var html = '';
    html += '<div class="panel-kicker"><span>RELATION · 关系</span><button class="panel-back" type="button" data-action="guide">← 返回指南</button></div>';
    html += '<div class="panel-badges">' +
      '<span class="badge badge-ghost"><i style="display:inline-block;width:7px;height:7px;border-radius:50%;background:' + t.color + '"></i>' + esc(t.name) + '</span>' +
      '<span class="badge ' + (official ? 'badge-official' : 'badge-evidence') + '">' + esc(evidence) + '</span></div>';
    html += '<h3 class="panel-title" style="font-size:27px">' + esc(link.label) + '</h3>';
    html += '<div class="route-row"><span class="badge badge-' + fromTier + '">' + tierName(fromTier) + '</span><span>' + esc(from.name) + '</span>' +
      '<span class="route-arrow">' + (dir ? '→' : '↔') + '</span>' +
      '<span class="badge badge-' + toTier + '">' + tierName(toTier) + '</span><span>' + esc(to.name) + '</span></div>';
    html += '<p class="link-desc">' + esc(link.desc) + '</p>';
    html += '<div class="theory-note"><p class="mini-kicker">理论读法</p>' + esc(link.theory) + '</div>';
    if (layer === 'pku' && link.source) {
      html += '<div class="panel-section"><h4>来源</h4><div class="source-list"><a class="source-link" href="' + esc(link.source.url) + '" target="_blank" rel="noopener">' + esc(link.source.label) + '</a></div></div>';
    } else if (layer === 'pku') {
      html += '<div class="panel-section"><h4>证据说明</h4><p class="empty-note">这条连线是作者基于培养方案与学科关系所作的<strong>结构性观察</strong>，不代表正式合作项目、经费往来或校方认定。</p></div>';
    } else {
      html += '<div class="panel-section"><h4>证据说明</h4><p class="empty-note">世界层连线为课堂示意，用来把世界体系理论的机制“画出来”；它不是量化因果结论，也不意味着现实中只有这一条路径。</p></div>';
    }
    html += '<div class="link-actions">' +
      '<button class="btn btn-outline btn-sm" type="button" data-open-node="' + link.from + '">看 ' + esc(from.name) + '</button>' +
      '<button class="btn btn-outline btn-sm" type="button" data-open-node="' + link.to + '">看 ' + esc(to.name) + '</button>' +
      '<button class="btn btn-ghost btn-sm" type="button" data-action="guide">回到读图指南</button></div>';
    detailPanel.innerHTML = html;
    detailPanel.scrollTop = 0;
  }

  function renderPersonPanel() {
    var me = DATA.pku.me;
    var html = '';
    html += '<div class="panel-kicker"><span>PERSONAL POSITION · 我的位置</span><button class="panel-back" type="button" data-action="guide">← 返回指南</button></div>';
    html += '<div class="panel-badges"><span class="badge big badge-gold">我的位置</span><span class="badge badge-ghost">外院 → 区研院</span><span class="badge badge-ghost">个人路径示意</span></div>';
    html += '<h3 class="panel-title">' + esc(me.name) + ' · 法语学习者</h3>';
    html += '<p class="panel-en">A FRENCH LEARNER LOCATING MYSELF</p>';
    html += '<p class="person-quote">' + esc(me.role) + '</p>';
    html += '<div class="why-list">' + me.desc.map(function (p) { return '<p class="link-desc" style="margin-bottom:12px">' + esc(p) + '</p>'; }).join('') + '</div>';
    html += '<div class="route-row" style="margin-top:14px"><span class="badge badge-ghost">外院</span><span>语言</span><span class="route-arrow">→</span><span class="badge badge-ghost">区研院</span><span>区域</span><span class="route-arrow">→</span><span class="badge badge-ghost">领域</span><span>经济 / 环境 / 传播 / 国际组织</span></div>';
    html += '<p class="empty-note">金色虚线是个人规划示意，不是数据；它把“核心化过程”画成一条可以走的路径：把语言能力变成进入区域与领域研究的通行证。</p>';
    html += '<div class="link-actions"><button class="btn btn-outline btn-sm" type="button" data-open-node="sfl">看 外院</button><button class="btn btn-outline btn-sm" type="button" data-open-node="ias">看 区研院</button></div>';
    detailPanel.innerHTML = html;
    detailPanel.scrollTop = 0;
  }

  function renderGuide() {
    var layer = state.layer;
    var html = '';
    html += '<div class="panel-kicker"><span>GUIDE · 读图指南</span><span>' + layerData(layer).layerEn + '</span></div>';
    html += '<h3 class="guide-title">' + (layer === 'world' ? '先看关系，<br>再看位置。' : '换一把尺，<br>看谁在移动。') + '</h3>';
    html += '<p class="guide-desc">' + (layer === 'world'
      ? '外圈是边缘，内圈是中心：半径不是地理距离，而是议价能力。方位保留从燕园看出去的真实方向——欧洲在西北，北美在东北，东南亚与非洲在南方；中国放在正上方，因为燕园就在中国。点任意国家看它控制什么、被什么定价。'
      : '同一组圆，换成了院系。默认权重（国际能见度 30%）下是 7–4–3；同一环里，分数越高越靠内——区研院（4.16）因此比经济、社科、工学院更靠近中心。换透镜，看外院、城环、马院怎样从边缘移入中心。') + '</p>';
    html += '<blockquote class="guide-quote">“世界体系是一个社会体系，它具有范围、结构、成员集团、合理规则和凝聚力。世界体系的生命力由各种冲突构成。”<br><span style="font-size:11.5px;font-family:var(--sans);color:var(--muted)">—— 伊曼纽尔·沃勒斯坦</span></blockquote>';
    html += '<div class="tour-list">' +
      '<button class="tour-btn" type="button" data-tour="line"><span class="tour-no">01</span><span><span class="tour-title">看一条连线</span><span class="tour-desc">区研院 × 光华：企业出海工作坊（官方报道）</span></span><span class="tour-go">→</span></button>' +
      '<button class="tour-btn" type="button" data-tour="contrast"><span class="tour-no">02</span><span><span class="tour-title">看一个反差</span><span class="tour-desc">外院：市场热度的边缘，学术声誉的中心</span></span><span class="tour-go">→</span></button>' +
      '<button class="tour-btn" type="button" data-tour="flow"><span class="tour-no">03</span><span><span class="tour-title">看一次流动</span><span class="tour-desc">四个时间切片：改革开放前 → 现在</span></span><span class="tour-go">→</span></button>' +
      '<button class="tour-btn" type="button" data-tour="three"><span class="tour-no">04</span><span><span class="tour-title">选三把尺</span><span class="tour-desc">五维选三维：让位置显影，也看见被遮蔽的维度</span></span><span class="tour-go">→</span></button>' +
      '</div>';
    html += '<div class="quick-group"><h5>快速定位 · 现实世界</h5><div class="chip-row">' +
      ['us', 'cn', 'fr', 'id', 'et'].map(function (id) { return '<button class="chip" type="button" data-goto-layer="world" data-open-node="' + id + '">' + esc(nodeName('world', id)) + '</button>'; }).join('') + '</div></div>';
    html += '<div class="quick-group"><h5>快速定位 · 燕园学科</h5><div class="chip-row">' +
      ['guanghua', 'ias', 'sfl', 'yuanpei', 'cue', 'marx'].map(function (id) {
        var n = findNode('pku', id);
        return '<button class="chip" type="button" data-goto-layer="pku" data-open-node="' + id + '">' + esc(n.short || n.name) + '</button>';
      }).join('') + '</div></div>';
    html += '<div class="quick-group"><h5>换一把尺，看位置怎么动</h5><div class="chip-row">' +
      '<button class="chip is-gold" type="button" data-goto-layer="pku" data-goto-lens="A">学术声誉透镜</button>' +
      '<button class="chip is-gold" type="button" data-goto-layer="pku" data-goto-lens="S">国家战略透镜</button>' +
      '<button class="chip is-gold" type="button" data-goto-layer="pku" data-goto-lens="I">国际能见度透镜</button>' +
      '</div></div>';
    detailPanel.innerHTML = html;
    detailPanel.scrollTop = 0;
  }

  function refreshPanel() {
    if (!state.selected) return;
    if (state.selected.kind === 'node') renderNodePanel();
    else if (state.selected.kind === 'link') {
      var le = linkEls.get(state.selected.id);
      if (le) renderLinkPanel(le.data);
    }
  }

  function scrollPanelIfNeeded(opts) {
    if (opts && opts.fromMap && window.innerWidth <= 980) {
      setTimeout(function () {
        detailPanel.scrollIntoView({ behavior: REDUCED ? 'auto' : 'smooth', block: 'start' });
      }, 80);
    }
  }

  function selectNode(id, opts) {
    opts = opts || {};
    var targetLayer = findNode('pku', id) ? 'pku' : (findNode('world', id) ? 'world' : null);
    if (!targetLayer) return;
    if (state.layer !== targetLayer) {
      setLayer(targetLayer, { openNodeId: id, fromMap: opts.fromMap, silent: opts.silent });
      return;
    }
    state.selected = { kind: 'node', id: id };
    state.hover = null;
    renderNodePanel();
    applyHighlight();
    scrollPanelIfNeeded(opts);
  }

  function selectLink(id, opts) {
    opts = opts || {};
    var targetLayer = linkLayer(id);
    if (!targetLayer) return;
    if (state.layer !== targetLayer) {
      setLayer(targetLayer, { openLinkId: id, fromMap: opts.fromMap, silent: opts.silent });
      return;
    }
    var link = findLink(state.layer, id);
    if (!link) return;
    if (!linkVisible(link)) {
      state.filter = state.layer === 'pku' ? 'all' : (link.featured ? 'featured' : link.type);
      renderFilterBar();
      applyFilter();
    }
    state.selected = { kind: 'link', id: id };
    state.hover = null;
    renderLinkPanel(link);
    applyHighlight();
    scrollPanelIfNeeded(opts);
  }

  function clearSelection() {
    state.selected = null;
    state.hover = null;
    applyHighlight();
    renderGuide();
  }

  function gotoAtlas(opts) {
    opts = opts || {};
    var targetLayer = opts.layer || state.layer;
    if (targetLayer !== state.layer) setLayer(targetLayer, { silent: true });
    if (opts.lens && opts.lens !== state.lens) setLens(opts.lens, { silent: true });
    if (opts.filter && opts.filter !== state.filter) setFilter(opts.filter);
    if (opts.openNodeId) selectNode(opts.openNodeId, { silent: true });
    else if (opts.openLinkId) selectLink(opts.openLinkId, { silent: true });
    else if (!opts.keepPanel) {
      state.selected = null; state.hover = null;
      applyHighlight(); renderGuide();
    }
    if (opts.scroll !== false) {
      var atlas = document.getElementById('atlas');
      if (atlas) atlas.scrollIntoView({ behavior: REDUCED ? 'auto' : 'smooth', block: 'start' });
    }
  }

  function runTour(tour) {
    if (tour === 'line') gotoAtlas({ layer: 'pku', lens: 'composite', filter: 'all', openLinkId: 'p_proj_gh' });
    else if (tour === 'contrast') gotoAtlas({ layer: 'pku', lens: 'A', filter: 'all', openNodeId: 'sfl' });
    else if (tour === 'flow') {
      var m = document.getElementById('mobility');
      if (m) m.scrollIntoView({ behavior: REDUCED ? 'auto' : 'smooth', block: 'start' });
      toast('拖动时间轴：改革开放前 → 改革开放后 → 2000 年初 → 现在');
    } else if (tour === 'three') {
      var t = document.getElementById('three');
      if (t) t.scrollIntoView({ behavior: REDUCED ? 'auto' : 'smooth', block: 'start' });
      toast('点击维度芯片：换一组三把尺，看位置怎样改变');
    }
  }

  /* =========================================================
     Static sections
     ========================================================= */
  function renderPersonal() {
    var p = DATA.personal;
    q('#personalEyebrow').textContent = p.eyebrow;
    q('#personalParagraphs').innerHTML = p.paragraphs.map(function (t) { return '<p>' + esc(t) + '</p>'; }).join('');
    q('#personalSign').textContent = p.signature;
  }

  function renderTheory() {
    var grid = q('#theoryGrid');
    grid.innerHTML = DATA.theory.map(function (t, i) {
      return '<article class="theory-card">' +
        '<div class="theory-head"><span class="theory-no">' + esc(t.no) + '</span><span class="theory-tag">' + esc(t.tag) + '</span></div>' +
        '<h3>' + esc(t.title) + '</h3>' +
        '<blockquote class="theory-quote">' + esc(t.quote) + '</blockquote>' +
        '<p class="theory-body">' + esc(t.body) + '</p>' +
        '<div class="theory-pku"><p class="mini-kicker">对应到燕园</p>' + esc(t.pku) + '</div>' +
        '<button class="theory-action" type="button" data-theory-index="' + i + '">' + esc(t.action.label) + ' <span aria-hidden="true">→</span></button>' +
        '</article>';
    }).join('');
    grid.addEventListener('click', function (e) {
      var btn = e.target.closest ? e.target.closest('[data-theory-index]') : null;
      if (!btn) return;
      var t = DATA.theory[Number(btn.dataset.theoryIndex)];
      if (!t) return;
      var a = t.action;
      if (a.type === 'scroll') {
        var el = document.querySelector(a.target);
        if (el) el.scrollIntoView({ behavior: REDUCED ? 'auto' : 'smooth', block: 'start' });
      } else {
        gotoAtlas({ layer: a.type, lens: a.lens, filter: a.filter, openNodeId: a.openNode, openLinkId: a.openLink });
      }
    });
  }

  function renderLimits() {
    q('#limitGrid').innerHTML = DATA.limitations.map(function (l) {
      return '<article class="limit-card">' +
        '<div class="limit-no">' + esc(l.no) + '</div>' +
        '<h3>' + esc(l.title) + '</h3>' +
        '<p>' + esc(l.body) + '</p>' +
        '<div class="limit-fix"><strong>本图的修正</strong>' + esc(l.fix) + '</div>' +
        '</article>';
    }).join('');
  }

  /* ---------------- method static + table + lab ---------------- */
  function renderMethodStatic() {
    var m = DATA.method;
    q('#methodIntro').textContent = m.intro;
    q('#methodDims').innerHTML = m.dimensions.map(function (d) {
      return '<div class="dim-row">' +
        '<div class="dim-key">' + esc(d.key) + '</div>' +
        '<div class="dim-main"><h4>' + esc(d.name) + '</h4><p>' + esc(d.desc) + '</p><p class="dim-proxy">代理指标：' + esc(d.proxy) + '</p></div>' +
        '<div class="dim-weight">' + d.weight + '%<small>默认权重</small></div>' +
        '</div>';
    }).join('');
    q('#rubricList').innerHTML = m.rubric.map(function (r) {
      return '<div class="rubric-row"><span class="rubric-score">' + esc(r.score) + '</span><span>' + esc(r.text) + '</span></div>';
    }).join('');
    q('#methodFormula').textContent = m.formula;
    q('#methodCaveat').textContent = m.caveat;
    q('#linkNote').textContent = m.linkNote;
    q('#sourceList').innerHTML = DATA.sources.map(function (s) {
      if (s.url) {
        return '<li>' + esc(s.label) + ' <a href="' + esc(s.url) + '" target="_blank" rel="noopener">' + esc(s.url) + '</a></li>';
      }
      return '<li>' + esc(s.label) + '</li>';
    }).join('');
    renderScoreTable();
  }

  function renderScoreTable() {
    var table = q('#scoreTable');
    var head = '<thead><tr><th>节点</th>' + DIMS.map(function (k) {
      return '<th class="num">' + esc(DATA.dims[k].name) + '<small>' + DATA.dims[k].short + ' · ' + Math.round(DATA.lenses.composite.weights[k] * 100) + '%</small></th>';
    }).join('') + '<th class="num">综合<small>composite</small></th><th>位置<small>默认权重</small></th></tr></thead>';
    var body = '<tbody>' + DATA.pku.nodes.map(function (n) {
      var comp = computeScore(n, 'composite'), tier = tierOfScore(comp);
      var cells = DIMS.map(function (k) {
        var v = n.scores[k];
        return '<td class="num"><span class="cell-score"><span class="cell-bar"><i style="width:' + (v / 5 * 100).toFixed(0) + '%"></i></span><span class="cell-num">' + v.toFixed(1) + '</span></span></td>';
      }).join('');
      return '<tr data-table-node="' + n.id + '" tabindex="0" role="button" aria-label="在地图上查看' + esc(n.name) + '">' +
        '<td><div class="cell-node"><b>' + esc(n.name) + '</b><small>' + esc(n.sector) + ' · ' + esc(n.short || '') + '</small></div></td>' +
        cells +
        '<td class="num"><span class="cell-comp" style="color:' + tierColor(tier) + '">' + fmt(comp, 2) + '</span></td>' +
        '<td><span class="badge badge-' + tier + '">' + tierName(tier) + '</span></td></tr>';
    }).join('') + '</tbody>';
    table.innerHTML = head + body;
    table.addEventListener('click', function (e) {
      var tr = e.target.closest ? e.target.closest('tr[data-table-node]') : null;
      if (tr) gotoAtlas({ layer: 'pku', lens: 'composite', filter: 'all', openNodeId: tr.dataset.tableNode });
    });
    table.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      var tr = e.target.closest ? e.target.closest('tr[data-table-node]') : null;
      if (tr) { e.preventDefault(); gotoAtlas({ layer: 'pku', lens: 'composite', filter: 'all', openNodeId: tr.dataset.tableNode }); }
    });
  }

  function normalizedLab() {
    var w = state.labWeights, total = 0;
    DIMS.forEach(function (k) { total += w[k]; });
    if (!total) {
      var eq = {}; DIMS.forEach(function (k) { eq[k] = 1 / DIMS.length; });
      return eq;
    }
    var n = {}; DIMS.forEach(function (k) { n[k] = w[k] / total; });
    return n;
  }
  function labResults() {
    var nw = normalizedLab();
    var rows = DATA.pku.nodes.map(function (node) {
      var s = 0; DIMS.forEach(function (k) { s += nw[k] * node.scores[k]; });
      return { node: node, score: s, tier: tierOfScore(s) };
    }).sort(function (a, b) { return b.score - a.score; });
    return { rows: rows, weights: nw };
  }
  function syncLabSliders() {
    DIMS.forEach(function (k) {
      var inp = q('#w_' + k), out = q('[data-out="' + k + '"]');
      if (inp) inp.value = state.labWeights[k];
      if (out) out.textContent = state.labWeights[k];
    });
    qa('.preset-btn').forEach(function (btn) {
      var p = DATA.method.presets.filter(function (x) { return x.key === btn.dataset.preset; })[0];
      var active = false;
      if (p) { active = DIMS.every(function (k) { return state.labWeights[k] === p.weights[k]; }); }
      btn.classList.toggle('is-active', active);
    });
  }
  function renderLabResult() {
    var res = labResults(), rows = res.rows;
    var counts = { core: 0, semi: 0, periphery: 0 };
    rows.forEach(function (r) { counts[r.tier]++; });
    var rawTotal = 0; DIMS.forEach(function (k) { rawTotal += state.labWeights[k]; });
    var totalEl = q('#labTotal');
    totalEl.innerHTML = '<span>滑块合计 ' + rawTotal + (rawTotal === 0 ? '（按等权显示）' : ' → 自动归一化') + '</span><span>' + weightsText(res.weights) + '</span>';
    q('#labResult').innerHTML = rows.map(function (r, i) {
      var t = r.tier, col = tierColor(t);
      return '<div class="lab-row">' +
        '<span class="lab-rank">' + String(i + 1).padStart(2, '0') + '</span>' +
        '<span class="lab-name">' + esc(r.node.short || r.node.name) + '</span>' +
        '<span class="lab-bar"><i style="width:' + clamp(r.score / 5 * 100, 0, 100).toFixed(1) + '%;background:' + col + '"></i></span>' +
        '<span class="lab-score">' + fmt(r.score, 2) + '</span>' +
        '<span class="lab-tier t-' + t + '">' + tierName(t) + '</span>' +
        '</div>';
    }).join('');
    q('#weightLab').dataset.counts = JSON.stringify(counts);
    q('#weightLab').dataset.weights = JSON.stringify(res.weights);
  }
  function initLab() {
    var m = DATA.method;
    q('#labPresets').innerHTML = m.presets.map(function (p) {
      return '<button class="preset-btn" type="button" data-preset="' + p.key + '">' + esc(p.name) + '</button>';
    }).join('');
    q('#labSliders').innerHTML = DIMS.map(function (k) {
      return '<div class="slider-row"><label for="w_' + k + '">' + esc(DATA.dims[k].name) + '</label>' +
        '<input id="w_' + k + '" data-dim="' + k + '" type="range" min="0" max="60" step="1" value="' + state.labWeights[k] + '">' +
        '<output data-out="' + k + '" for="w_' + k + '">' + state.labWeights[k] + '</output></div>';
    }).join('');
    q('#labPresets').addEventListener('click', function (e) {
      var btn = e.target.closest ? e.target.closest('[data-preset]') : null;
      if (!btn) return;
      var p = m.presets.filter(function (x) { return x.key === btn.dataset.preset; })[0];
      if (!p) return;
      DIMS.forEach(function (k) { state.labWeights[k] = p.weights[k]; });
      syncLabSliders();
      renderLabResult();
    });
    q('#labSliders').addEventListener('input', function (e) {
      var inp = e.target;
      if (!inp.dataset || !inp.dataset.dim) return;
      state.labWeights[inp.dataset.dim] = Number(inp.value);
      syncLabSliders();
      renderLabResult();
    });
    q('#resetWeights').addEventListener('click', function () {
      DIMS.forEach(function (k) { state.labWeights[k] = m.presets[0].weights[k]; });
      syncLabSliders();
      renderLabResult();
      toast('已恢复默认权重');
    });
    q('#applyWeights').addEventListener('click', function () {
      var res = labResults();
      var w = {};
      DIMS.forEach(function (k) { w[k] = res.weights[k]; });
      state.customWeights = w;
      DATA.lenses.custom.weights = w;
      var counts = { core: 0, semi: 0, periphery: 0 };
      res.rows.forEach(function (r) { counts[r.tier]++; });
      gotoAtlas({ layer: 'pku', lens: 'custom', filter: 'all' });
      toast('已带着自定义权重回到地图：中心 ' + counts.core + ' · 半边缘 ' + counts.semi + ' · 边缘 ' + counts.periphery);
    });
    syncLabSliders();
    renderLabResult();
  }

  /* =========================================================
     Mobility
     ======================================================= */
  function captureTokens() {
    var map = new Map();
    if (!mobilityEls) return map;
    qa('.token[data-id]', mobilityEls.host).forEach(function (el) {
      map.set(el.dataset.id, el.getBoundingClientRect());
    });
    return map;
  }
  function flipTokens(first) {
    if (!first || !first.size || !mobilityEls) return;
    qa('.token[data-id]', mobilityEls.host).forEach(function (el) {
      var f = first.get(el.dataset.id);
      if (!f) return;
      var l = el.getBoundingClientRect();
      var dx = f.left - l.left, dy = f.top - l.top;
      if (Math.abs(dx) + Math.abs(dy) < 1) return;
      el.style.transition = 'none';
      el.style.transform = 'translate(' + dx + 'px,' + dy + 'px)';
      void el.getBoundingClientRect();
      el.style.transition = 'transform .62s cubic-bezier(.22,.8,.24,1)';
      el.style.transform = 'translate(0,0)';
    });
  }
  function initMobility() {
    var m = DATA.mobility;
    var host = q('#mobilityApp');
    host.innerHTML =
      '<div class="mob-top"><div class="mob-tabs" id="mobTabs" role="tablist" aria-label="选择样本"></div><p class="mob-track-desc" id="mobTrackDesc"></p></div>' +
      '<div class="mob-time"><div class="mob-year" id="mobYear"></div><p class="mob-keyline" id="mobKeyline"></p></div>' +
      '<div class="mob-range-wrap"><input class="mob-range" id="mobRange" type="range" min="0" max="' + (m.stops.length - 1) + '" step="1" value="' + state.mobilityStop + '" aria-label="选择时间切片"></div>' +
      '<div class="mob-ticks" id="mobTicks"></div>' +
      '<div class="mob-cols" id="mobCols"></div>' +
      '<div class="mob-unborn" id="mobUnborn"></div>' +
      '<p class="mob-note" id="mobNote"></p>' +
      '<div class="mob-moves" id="mobMoves"></div>' +
      '<p class="mob-caveat">' + esc(m.caveat) + '</p>';
    mobilityEls = {
      host: host,
      tabs: q('#mobTabs'), desc: q('#mobTrackDesc'), year: q('#mobYear'), keyline: q('#mobKeyline'),
      range: q('#mobRange'), ticks: q('#mobTicks'), cols: q('#mobCols'), unborn: q('#mobUnborn'),
      note: q('#mobNote'), moves: q('#mobMoves')
    };
    q('#mobilityVars').innerHTML = m.variables.map(function (v) {
      return '<div class="var-item"><h4>' + esc(v.name) + '</h4><p>' + esc(v.desc) + '</p></div>';
    }).join('');

    mobilityEls.tabs.addEventListener('click', function (e) {
      var btn = e.target.closest ? e.target.closest('[data-track]') : null;
      if (!btn || btn.dataset.track === state.mobilityTrack) return;
      var first = captureTokens();
      state.mobilityTrack = btn.dataset.track;
      updateMobility({ flipFirst: first });
    });
    mobilityEls.ticks.addEventListener('click', function (e) {
      var btn = e.target.closest ? e.target.closest('[data-stop]') : null;
      if (!btn) return;
      var stop = Number(btn.dataset.stop);
      if (stop === state.mobilityStop) return;
      var first = captureTokens();
      state.mobilityStop = stop;
      updateMobility({ flipFirst: first });
    });
    mobilityEls.range.addEventListener('input', function () {
      var first = captureTokens();
      state.mobilityStop = Number(mobilityEls.range.value);
      updateMobility({ flipFirst: first });
    });
    updateMobility();
  }

  function updateMobility(opts) {
    opts = opts || {};
    var m = DATA.mobility, track = m.tracks[state.mobilityTrack];
    var stop = clamp(state.mobilityStop, 0, m.stops.length - 1);
    state.mobilityStop = stop;
    var year = m.stops[stop];

    mobilityEls.tabs.innerHTML = Object.keys(m.tracks).map(function (k) {
      var t = m.tracks[k];
      return '<button class="mob-tab' + (state.mobilityTrack === k ? ' is-active' : '') + '" type="button" role="tab" aria-selected="' + (state.mobilityTrack === k ? 'true' : 'false') + '" data-track="' + k + '">' + esc(t.name) + '</button>';
    }).join('');
    mobilityEls.desc.textContent = track.desc;
    mobilityEls.year.innerHTML = year + '<small>STOP 0' + (stop + 1) + ' / 0' + m.stops.length + '</small>';
    mobilityEls.keyline.textContent = track.name + ' · ' + m.stops[0] + ' — ' + m.stops[m.stops.length - 1];
    mobilityEls.range.value = stop;
    mobilityEls.range.style.setProperty('--p', (stop / (m.stops.length - 1) * 100).toFixed(1) + '%');
    mobilityEls.range.setAttribute('aria-valuetext', year);
    mobilityEls.ticks.innerHTML = m.stops.map(function (y, i) {
      return '<button class="mob-tick' + (i === stop ? ' is-active' : '') + '" type="button" data-stop="' + i + '">' + y + '</button>';
    }).join('');

    var colsHtml = '';
    [0, 1, 2].forEach(function (ti) {
      var tkey = TIERS[ti];
      var items = track.units.filter(function (u) { return track.positions[u.id][stop] === ti; });
      var tokens = items.map(function (u) {
        var pos = track.positions[u.id];
        var cls = 'same', sym = '·', title = '';
        if (stop > 0) {
          var prev = pos[stop - 1];
          if (prev === -1) { cls = 'new'; sym = '✦'; title = '新入图（此前未建制）'; }
          else if (ti < prev) { cls = 'up'; sym = '↑'; title = '较上一时间点上升'; }
          else if (ti > prev) { cls = 'down'; sym = '↓'; title = '较上一时间点下降'; }
          else { title = '位置未变'; }
        }
        return '<span class="token" data-id="' + u.id + '" title="' + esc(u.name + '：' + tierName(tkey) + (title ? '（' + title + '）' : '')) + '">' + esc(u.name) + '<span class="tok-arrow ' + cls + '">' + sym + '</span></span>';
      }).join('');
      if (!items.length) tokens = '<span class="token is-placeholder">本时间点无样本</span>';
      colsHtml += '<div class="mob-col" style="--tier-color:' + tierColor(tkey) + '">' +
        '<div class="mob-col-head"><h4>' + tierName(tkey) + '</h4><span>' + DATA.tiers[tkey].en + ' · ' + items.length + '</span></div>' +
        '<div class="mob-tokens">' + tokens + '</div></div>';
    });
    mobilityEls.cols.innerHTML = colsHtml;

    var unborn = track.units.filter(function (u) { return track.positions[u.id][stop] === -1; });
    if (unborn.length) {
      mobilityEls.unborn.style.display = 'flex';
      mobilityEls.unborn.innerHTML = '<span class="mob-unborn-label">尚未建制 / NOT YET FOUNDED</span>' +
        unborn.map(function (u) { return '<span class="token is-unborn" data-id="' + u.id + '">' + esc(u.name) + '</span>'; }).join('');
    } else {
      mobilityEls.unborn.style.display = 'none';
      mobilityEls.unborn.innerHTML = '';
    }

    mobilityEls.note.textContent = track.notes[stop];

    function posName(v) { return v === -1 ? '未建制' : tierName(TIERS[v]); }
    var moves = [];
    track.units.forEach(function (u) {
      var pos = track.positions[u.id];
      if (pos[0] !== pos[stop]) {
        moves.push('<span class="move-chip">' + esc(u.name) + ' <b>' + posName(pos[0]) + ' → ' + posName(pos[stop]) + '</b></span>');
      }
    });
    if (!moves.length) {
      moves.push('<span class="move-chip">' + (stop === 0
        ? '起点：“' + m.stops[0] + '”的位置，尚未发生移动'
        : '截至“' + year + '”：本样本组没有新的跨层移动') + '</span>');
    }
    mobilityEls.moves.innerHTML = moves.join('');

    if (opts.flipFirst) {
      if (REDUCED) return;
      requestAnimationFrame(function () { flipTokens(opts.flipFirst); });
    }
  }

  /* =========================================================
     Hero plate ticks, nav, scroll spy
     ======================================================= */
  function buildPlateTicks() {
    var g = document.getElementById('plateTicks');
    if (!g) return;
    var html = '';
    for (var a = 0; a < 360; a += 10) {
      var r1 = 234, r2 = (a % 90 === 0 ? 244 : (a % 30 === 0 ? 240 : 237));
      var p1 = polar(a, r1, 280, 280), p2 = polar(a, r2, 280, 280);
      html += '<line x1="' + p1.x.toFixed(1) + '" y1="' + p1.y.toFixed(1) + '" x2="' + p2.x.toFixed(1) + '" y2="' + p2.y.toFixed(1) + '"/>';
    }
    g.innerHTML = html;
  }

  function initNav() {
    var nav = q('#mainNav'), btn = q('#menuBtn');
    function closeMenu() {
      nav.classList.remove('is-open');
      btn.classList.remove('is-open');
      btn.setAttribute('aria-expanded', 'false');
    }
    btn.addEventListener('click', function () {
      var open = nav.classList.toggle('is-open');
      btn.classList.toggle('is-open', open);
      btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
    nav.addEventListener('click', function (e) {
      if (e.target.closest && e.target.closest('a')) closeMenu();
    });
    document.addEventListener('click', function (e) {
      if (!nav.contains(e.target) && !btn.contains(e.target)) closeMenu();
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        closeMenu();
        if (state.selected) clearSelection();
      }
    });

    // scroll spy
    var sections = ['atlas', 'mobility', 'three', 'method'].map(function (id) { return document.getElementById(id); }).filter(Boolean);
    var links = qa('.main-nav a');
    if ('IntersectionObserver' in window) {
      var obs = new IntersectionObserver(function (entries) {
        entries.forEach(function (en) {
          if (en.isIntersecting) {
            links.forEach(function (a) {
              a.classList.toggle('is-active', a.getAttribute('href') === '#' + en.target.id);
            });
          }
        });
      }, { rootMargin: '-38% 0px -55% 0px', threshold: 0 });
      sections.forEach(function (s) { obs.observe(s); });
    }
  }

  /* =========================================================
     Event bindings for atlas
     ======================================================= */
  function initAtlasEvents() {
    qa('.layer-tab').forEach(function (btn) {
      btn.addEventListener('click', function () {
        if (btn.dataset.layer !== state.layer) setLayer(btn.dataset.layer);
      });
    });
    lensBar.addEventListener('click', function (e) {
      var btn = e.target.closest ? e.target.closest('[data-lens]') : null;
      if (btn) setLens(btn.dataset.lens);
    });
    filterBar.addEventListener('click', function (e) {
      var btn = e.target.closest ? e.target.closest('[data-filter]') : null;
      if (btn && btn.dataset.filter !== state.filter) setFilter(btn.dataset.filter);
    });
    q('#resetBtn').addEventListener('click', resetAll);

    // SVG interactions
    svg.addEventListener('mouseover', function (e) {
      if (!e.target.closest) return;
      var nodeEl = e.target.closest('.node');
      if (nodeEl) {
        if (state.hover && state.hover.kind === 'node' && state.hover.id === nodeEl.dataset.id) return;
        state.hover = { kind: 'node', id: nodeEl.dataset.id };
        applyHighlight();
        return;
      }
      var linkEl = e.target.closest('.link');
      if (linkEl) {
        if (state.hover && state.hover.kind === 'link' && state.hover.id === linkEl.dataset.id) return;
        state.hover = { kind: 'link', id: linkEl.dataset.id };
        applyHighlight();
      }
    });
    svg.addEventListener('mouseout', function (e) {
      var to = e.relatedTarget;
      if (to && svg.contains(to)) {
        var next = to.closest ? (to.closest('.node') || to.closest('.link')) : null;
        if (next) return;
      }
      if (state.hover) { state.hover = null; applyHighlight(); }
    });
    svg.addEventListener('click', function (e) {
      if (!e.target.closest) return;
      var nodeEl = e.target.closest('.node');
      if (nodeEl) { selectNode(nodeEl.dataset.id, { fromMap: true }); return; }
      var linkEl = e.target.closest('.link');
      if (linkEl) { selectLink(linkEl.dataset.id, { fromMap: true }); }
    });
    svg.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      if (!e.target.closest) return;
      var nodeEl = e.target.closest('.node');
      if (nodeEl) { e.preventDefault(); selectNode(nodeEl.dataset.id, { fromMap: true }); return; }
      var linkEl = e.target.closest('.link');
      if (linkEl) { e.preventDefault(); selectLink(linkEl.dataset.id, { fromMap: true }); }
    });

    // Panel delegation
    detailPanel.addEventListener('click', function (e) {
      if (!e.target.closest) return;
      var btn = e.target.closest('button');
      if (!btn) return;
      if (btn.dataset.action === 'guide') { clearSelection(); return; }
      if (btn.dataset.openNode) { selectNode(btn.dataset.openNode); return; }
      if (btn.dataset.openLink) { selectLink(btn.dataset.openLink); return; }
      if (btn.dataset.tour) { runTour(btn.dataset.tour); return; }
      if (btn.dataset.gotoLayer) {
        gotoAtlas({
          layer: btn.dataset.gotoLayer,
          lens: btn.dataset.gotoLens,
          openNodeId: btn.dataset.openNode,
          openLinkId: btn.dataset.openLink,
          scroll: false
        });
        return;
      }
    });
  }

  /* =========================================================
     Init
     ======================================================= */
  function init() {
    atlasShell = q('.atlas-shell');
    svg = q('#atlasSvg');
    defs = document.createElementNS('http://www.w3.org/2000/svg', 'defs');
    bgLayer = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    linksLayer = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    personLayer = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    nodesLayer = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    bgLayer.setAttribute('aria-hidden', 'true');
    svg.appendChild(defs);
    svg.appendChild(bgLayer);
    svg.appendChild(linksLayer);
    svg.appendChild(personLayer);
    svg.appendChild(nodesLayer);

    detailPanel = q('#detailPanel');
    lensBar = q('#lensBar');
    filterBar = q('#filterBar');
    mapPlateLabel = q('#mapPlateLabel');
    mapHint = q('#mapHint');
    mapCaveat = q('#mapCaveat');
    mapLegend = q('#mapLegend');
    toastEl = q('#toast');

    // static sections
    buildPlateTicks();
    initNav();
    renderMethodStatic();
    initLab();
    initMobility();
    initThree();
    initAtlasEvents();

    // initial layer state (may come from URL params)
    if (state.layer !== 'world' && state.layer !== 'pku') state.layer = 'world';
    if (state.filter !== 'featured' && state.filter !== 'all') {
      var ld = layerData(state.layer);
      if (!ld.linkTypes[state.filter]) state.filter = state.layer === 'world' ? 'featured' : 'all';
    }
    state.layout = buildLayout(state.layer);
    buildDefs();
    bgLayer.innerHTML = buildBgHTML();
    buildNodes();
    buildLinks();
    buildPerson();
    renderLegend();
    renderFilterBar();
    syncToolbar();
    applyFilter();
    applyHighlight();
    renderGuide();

    // deep link after everything is ready
    if (deepLink) {
      if (deepLink.kind === 'node') selectNode(deepLink.id);
      else if (deepLink.kind === 'link') selectLink(deepLink.id);
    }

    // test / debug hook
    window.__atlas = {
      state: state,
      data: DATA,
      setLayer: setLayer, setLens: setLens, setFilter: setFilter,
      selectNode: selectNode, selectLink: selectLink,
      gotoAtlas: gotoAtlas, clearSelection: clearSelection,
      openNode: selectNode, openLink: selectLink,
      three: { set: setThreeDims, get: function () { return state.three.slice(); }, select: selectThreeSchool }
    };
  }

  /* =========================================================
     三把尺：从五个维度中选三个，呈现院系的三维示意点位
     ========================================================= */
  var THREE_O = { x: 168, y: 448 };
  var THREE_V = [[330, 58], [0, -330], [158, -96]];
  var THREE_COLORS = ['#A83226', '#2E5D8A', '#2E7D6E'];
  var THREE_KEYS = ['X', 'Y', 'Z'];
  var threeEls = null;

  function threeP(u) {
    return {
      x: THREE_O.x + u[0] * THREE_V[0][0] + u[1] * THREE_V[1][0] + u[2] * THREE_V[2][0],
      y: THREE_O.y + u[0] * THREE_V[0][1] + u[1] * THREE_V[1][1] + u[2] * THREE_V[2][1]
    };
  }
  function threeTw(text, fs) {
    var w = 0;
    Array.from(String(text)).forEach(function (ch) {
      w += /[\u2e80-\u9fff\uff00-\uffef]/.test(ch) ? fs * 1.02 : fs * 0.58;
    });
    return w;
  }

  function threeAxesHTML(sel, ranges) {
    var svg = '';
    function seg(p1, p2, cls) {
      return '<line class="' + cls + '" x1="' + p1.x.toFixed(1) + '" y1="' + p1.y.toFixed(1) + '" x2="' + p2.x.toFixed(1) + '" y2="' + p2.y.toFixed(1) + '"/>';
    }
    var ts = [0.25, 0.5, 0.75];
    ts.forEach(function (t) {
      // bottom face y=0
      svg += seg(threeP([t, 0, 0]), threeP([t, 0, 1]), 'cube-grid');
      svg += seg(threeP([0, 0, t]), threeP([1, 0, t]), 'cube-grid');
      // back-left face z=0
      svg += seg(threeP([t, 0, 0]), threeP([t, 1, 0]), 'cube-grid');
      svg += seg(threeP([0, t, 0]), threeP([1, t, 0]), 'cube-grid');
      // back-right face x=1
      svg += seg(threeP([1, t, 0]), threeP([1, t, 1]), 'cube-grid');
      svg += seg(threeP([1, 0, t]), threeP([1, 1, t]), 'cube-grid');
    });
    var edges = [
      [[0, 0, 0], [1, 0, 0]], [[0, 0, 0], [0, 1, 0]], [[0, 0, 0], [0, 0, 1]],
      [[1, 0, 0], [1, 1, 0]], [[1, 0, 0], [1, 0, 1]], [[0, 1, 0], [1, 1, 0]],
      [[0, 1, 0], [0, 1, 1]], [[0, 0, 1], [1, 0, 1]], [[0, 0, 1], [0, 1, 1]],
      [[1, 1, 0], [1, 1, 1]], [[1, 0, 1], [1, 1, 1]], [[0, 1, 1], [1, 1, 1]]
    ];
    edges.forEach(function (ed, idx) {
      var back = (idx === 1 || idx === 5 || idx === 6) ? ' is-back' : '';
      svg += seg(threeP(ed[0]), threeP(ed[1]), 'cube-edge' + back);
    });
    // axes
    var unit = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
    for (var a = 0; a < 3; a++) {
      var e = threeP(unit[a]);
      var dx = e.x - THREE_O.x, dy = e.y - THREE_O.y, L = Math.sqrt(dx * dx + dy * dy) || 1;
      var ux = dx / L, uy = dy / L, col = THREE_COLORS[a];
      var ex = e.x + ux * 4, ey = e.y + uy * 4;
      svg += '<line class="axis-line" x1="' + THREE_O.x + '" y1="' + THREE_O.y + '" x2="' + ex.toFixed(1) + '" y2="' + ey.toFixed(1) + '" style="stroke:' + col + '"/>';
      var tx = ex + ux * 8, ty = ey + uy * 8;
      var lx = ex - uy * 5.5, ly = ey + ux * 5.5, rx = ex + uy * 5.5, ry = ey - ux * 5.5;
      svg += '<path d="M' + tx.toFixed(1) + ',' + ty.toFixed(1) + ' L' + lx.toFixed(1) + ',' + ly.toFixed(1) + ' L' + rx.toFixed(1) + ',' + ry.toFixed(1) + ' Z" fill="' + col + '"/>';
      for (var k = 0; k <= 4; k++) {
        var t = k / 4;
        var p = threeP(a === 0 ? [t, 0, 0] : (a === 1 ? [0, t, 0] : [0, 0, t]));
        var px = -uy * 4, py = ux * 4;
        svg += '<line class="axis-tick" x1="' + (p.x - px).toFixed(1) + '" y1="' + (p.y - py).toFixed(1) + '" x2="' + (p.x + px).toFixed(1) + '" y2="' + (p.y + py).toFixed(1) + '" style="stroke:' + col + '"/>';
      }
    }
    // axis titles
    var pX = threeP([1, 0, 0]), pY = threeP([0, 1, 0]), pZ = threeP([0, 0, 1]);
    svg += '<text class="axis-title" x="' + (pX.x + 16).toFixed(1) + '" y="' + (pX.y + 24).toFixed(1) + '" text-anchor="start" style="fill:' + THREE_COLORS[0] + '">X · ' + esc(DATA.dims[sel[0]].name) + '</text>';
    svg += '<text class="axis-sub" x="' + (pX.x + 16).toFixed(1) + '" y="' + (pX.y + 40).toFixed(1) + '" text-anchor="start">X 轴 · 实际 ' + fmt(ranges[sel[0]].min, 1) + '–' + fmt(ranges[sel[0]].max, 1) + ' 分</text>';
    svg += '<text class="axis-title" x="' + (pY.x - 14).toFixed(1) + '" y="' + (pY.y - 8).toFixed(1) + '" text-anchor="end" style="fill:' + THREE_COLORS[1] + '">Y · ' + esc(DATA.dims[sel[1]].name) + '</text>';
    svg += '<text class="axis-sub" x="' + (pY.x - 14).toFixed(1) + '" y="' + (pY.y - 24).toFixed(1) + '" text-anchor="end">Y 轴 · 实际 ' + fmt(ranges[sel[1]].min, 1) + '–' + fmt(ranges[sel[1]].max, 1) + ' 分</text>';
    // Z 轴标题放在立方体右侧空白带，避免与低位点（马院、城环、经济等）标签相撞
    svg += '<line x1="654" y1="296" x2="664" y2="296" stroke="' + THREE_COLORS[2] + '" stroke-width="2.2" stroke-linecap="round"/>';
    svg += '<text class="axis-title" x="668" y="300" text-anchor="start" style="fill:' + THREE_COLORS[2] + '">Z · ' + esc(DATA.dims[sel[2]].name) + '</text>';
    svg += '<text class="axis-sub" x="668" y="316" text-anchor="start">实际 ' + fmt(ranges[sel[2]].min, 1) + '–' + fmt(ranges[sel[2]].max, 1) + ' 分</text>';
    // origin marker
    svg += '<circle cx="' + THREE_O.x + '" cy="' + THREE_O.y + '" r="3" fill="#1B1F2A"/>';
    return svg;
  }

  function drawThree() {
    if (!threeEls) return;
    var sel = state.three;
    var chipOrder = sel.concat(DIMS.filter(function (k) { return sel.indexOf(k) === -1; }));
    threeEls.chips.innerHTML = chipOrder.map(function (k) {
      var idx = sel.indexOf(k), on = idx !== -1;
      var mark = on
        ? '<span class="chip-order" style="background:' + THREE_COLORS[idx] + '">' + THREE_KEYS[idx] + '</span>'
        : '<span class="chip-dot"></span>';
      return '<button class="three-chip' + (on ? ' is-on' : '') + '" type="button" data-three-dim="' + k + '" aria-pressed="' + (on ? 'true' : 'false') + '">' + mark + esc(DATA.dims[k].name) + '</button>';
    }).join('');

    if (sel.length < 3) {
      threeEls.status.textContent = '已选 ' + sel.length + ' 个，再选 ' + (3 - sel.length) + ' 个维度即可显影。' + (sel.length ? '（点击已选维度可移除）' : '');
      threeEls.svg.innerHTML =
        '<rect x="120" y="160" width="520" height="236" rx="8" fill="rgba(255,255,255,.45)" stroke="rgba(27,31,42,.28)" stroke-dasharray="4 6"/>' +
        '<text x="380" y="262" text-anchor="middle" class="axis-title" style="font-size:20px">还需要选 ' + (3 - sel.length) + ' 个维度</text>' +
        '<text x="380" y="294" text-anchor="middle" class="axis-sub" style="font-size:11px">五把尺太多时难以比较；先选三把，空间才会出现</text>';
      threeEls.summary.innerHTML = sel.map(function (k, i) {
        return '<span class="ax-sum"><b style="color:' + THREE_COLORS[i] + '">' + THREE_KEYS[i] + '</b>' + esc(DATA.dims[k].name) + '</span>';
      }).join('');
      threeEls.list.innerHTML = '<p class="td-empty">选满三个维度后，这里会按三项均分给出临时排序。</p>';
      threeEls.detail.innerHTML = '<p class="td-empty">五把尺同时在场时，没有唯一的排序；选三把，只是换一种清晰的代价。</p>';
      return;
    }

    threeEls.status.innerHTML = '已选 3 个：' + sel.map(function (k, i) {
      return '<b style="color:' + THREE_COLORS[i] + '">' + THREE_KEYS[i] + '</b> = ' + esc(DATA.dims[k].name);
    }).join(' · ') + '。点击未选维度会替换最早选择的 X 轴维度；点击已选可移除。';

    var ranges = {};
    sel.forEach(function (k) {
      var vals = DATA.pku.nodes.map(function (n) { return n.scores[k]; });
      ranges[k] = { min: Math.min.apply(null, vals), max: Math.max.apply(null, vals) };
    });
    var items = DATA.pku.nodes.map(function (n) {
      var u = sel.map(function (k) {
        var rg = ranges[k];
        return rg.max === rg.min ? 0.5 : (n.scores[k] - rg.min) / (rg.max - rg.min);
      });
      var p = threeP(u);
      var tierC = tierOfScore(computeScore(n, 'composite'));
      var mean = (n.scores[sel[0]] + n.scores[sel[1]] + n.scores[sel[2]]) / 3;
      return { node: n, p: p, tierC: tierC, mean: mean, depth: u[0] + u[2] - u[1] * 0.25 };
    });

    // greedy label placement, avoiding dots and previous labels
    var placed = [], labels = {};
    items.slice().sort(function (a, b) { return a.p.y - b.p.y || a.p.x - b.p.x; }).forEach(function (it) {
      var nm = it.node.short || it.node.name;
      var w = threeTw(nm, 11.5);
      var cands = [
        [0, -13, 'middle'], [0, 14, 'middle'], [13, 1, 'start'], [-13, 1, 'end'],
        [11, -11, 'start'], [-11, -11, 'end'], [11, 11, 'start'], [-11, 11, 'end'],
        [0, -25, 'middle'], [0, 26, 'middle'], [24, -1, 'start'], [-24, -1, 'end']
      ];
      var chosen = null;
      for (var ci = 0; ci < cands.length; ci++) {
        var c = cands[ci], box;
        if (c[2] === 'middle') box = { x1: it.p.x - w / 2, x2: it.p.x + w / 2 };
        else if (c[2] === 'start') box = { x1: it.p.x + c[0], x2: it.p.x + c[0] + w };
        else box = { x1: it.p.x + c[0] - w, x2: it.p.x + c[0] };
        box.y1 = it.p.y + c[1] - 7; box.y2 = it.p.y + c[1] + 7;
        if (box.x1 < 6 || box.x2 > 754 || box.y1 < 6 || box.y2 > 554) continue;
        var conflict = false;
        for (var pi = 0; pi < items.length; pi++) {
          var q = items[pi].p;
          if (q.x > box.x1 - 5 && q.x < box.x2 + 5 && q.y > box.y1 - 5 && q.y < box.y2 + 5) { conflict = true; break; }
        }
        if (conflict) continue;
        for (var li = 0; li < placed.length; li++) {
          var b = placed[li];
          if (!(box.x2 < b.x1 - 2 || box.x1 > b.x2 + 2 || box.y2 < b.y1 - 2 || box.y1 > b.y2 + 2)) { conflict = true; break; }
        }
        if (!conflict) { chosen = { c: c, box: box }; break; }
      }
      if (!chosen) {
        var c0 = cands[0];
        chosen = { c: c0, box: { x1: it.p.x - w / 2, x2: it.p.x + w / 2, y1: it.p.y - 20, y2: it.p.y - 6 } };
      }
      placed.push(chosen.box);
      labels[it.node.id] = { dx: chosen.c[0], dy: chosen.c[1], anchor: chosen.c[2] };
    });

    var ptsHtml = '';
    items.slice().sort(function (a, b) { return a.depth - b.depth; }).forEach(function (it) {
      var id = it.node.id, li = labels[id], col = DATA.tiers[it.tierC].color;
      var active = state.threeSelected === id ? ' is-active' : '';
      var dimsTxt = sel.map(function (k) { return DATA.dims[k].name + ' ' + it.node.scores[k].toFixed(1); }).join('，');
      ptsHtml += '<g class="tpoint' + active + '" data-id="' + id + '" transform="translate(' + it.p.x.toFixed(1) + ',' + it.p.y.toFixed(1) + ')" tabindex="0" role="button" aria-label="' + esc(it.node.name + '：' + dimsTxt) + '">' +
        '<title>' + esc(it.node.name + '：' + dimsTxt) + '</title>' +
        '<circle class="tpoint-halo" r="15" cx="0" cy="0"/>' +
        '<circle class="tpoint-dot" r="6.2" cx="0" cy="0" style="fill:' + col + '"/>' +
        '<text class="tpoint-label" x="' + li.dx + '" y="' + li.dy + '" text-anchor="' + li.anchor + '" dominant-baseline="middle">' + esc(it.node.short || it.node.name) + '</text>' +
        '</g>';
    });
    threeEls.svg.innerHTML = threeAxesHTML(sel, ranges) + ptsHtml;

    // sort & side list
    var rows = items.slice().sort(function (a, b) {
      return b.mean - a.mean || computeScore(b.node, 'composite') - computeScore(a.node, 'composite');
    });
    threeEls.summary.innerHTML = sel.map(function (k, i) {
      return '<span class="ax-sum"><b style="color:' + THREE_COLORS[i] + '">' + THREE_KEYS[i] + '</b>' + esc(DATA.dims[k].name) + '</span>';
    }).join('');
    threeEls.list.innerHTML = rows.map(function (it, idx) {
      var id = it.node.id;
      return '<button class="three-row' + (state.threeSelected === id ? ' is-active' : '') + '" type="button" data-three-id="' + id + '">' +
        '<span class="tr-rank">' + String(idx + 1).padStart(2, '0') + '</span>' +
        '<span class="tr-name">' + esc(it.node.short || it.node.name) + '</span>' +
        '<span class="tr-bar"><i style="width:' + clamp(it.mean / 5 * 100, 0, 100).toFixed(1) + '%"></i></span>' +
        '<span class="tr-score">' + fmt(it.mean, 2) + '</span></button>';
    }).join('');

    if (state.threeSelected) {
      var f = items.filter(function (x) { return x.node.id === state.threeSelected; })[0];
      if (f) {
        var n = f.node, offDims = DIMS.filter(function (k) { return sel.indexOf(k) === -1; });
        var html = '<div class="td-name">' + esc(n.name) + '<span class="badge badge-' + f.tierC + '">' + tierName(f.tierC) + '</span><small>' + esc(n.sector) + '</small></div>';
        html += '<div class="td-scores">' + sel.map(function (k, i) {
          return '<span class="td-pill"><b style="color:' + THREE_COLORS[i] + '">' + THREE_KEYS[i] + '</b> ' + esc(DATA.dims[k].name) + '<b>' + n.scores[k].toFixed(1) + '</b></span>';
        }).join('') + '</div>';
        html += '<div class="td-scores">' + offDims.map(function (k) {
          return '<span class="td-pill is-off">未选：' + esc(DATA.dims[k].name) + '<b>' + n.scores[k].toFixed(1) + '</b></span>';
        }).join('') + '</div>';
        html += '<p class="td-note">三项均值 <b>' + fmt(f.mean, 2) + '</b>（仅用于本示意图的临时排序）。未选的 ' + offDims.map(function (k) { return esc(DATA.dims[k].name); }).join('、') + ' 暂不参与——它们不是不重要，只是被暂时遮蔽。</p>';
        threeEls.detail.innerHTML = html;
      } else {
        threeEls.detail.innerHTML = '<p class="td-empty">点击图中圆点或上方列表，查看这个院系在三个维度上的得分，以及被暂时遮蔽的两个维度。</p>';
      }
    } else {
      threeEls.detail.innerHTML = '<p class="td-empty">点击图中圆点或上方列表，查看这个院系在三个维度上的得分，以及被暂时遮蔽的两个维度。</p>';
    }
  }

  function setThreeDims(dims) {
    if (!Array.isArray(dims) || dims.length < 1 || dims.length > 3) return;
    var seen = {}, out = [];
    dims.forEach(function (k) {
      if (DATA.dims[k] && !seen[k]) { seen[k] = true; out.push(k); }
    });
    state.three = out;
    state.threeSelected = null;
    drawThree();
  }
  function selectThreeSchool(id) {
    if (!findNode('pku', id)) return;
    state.threeSelected = id;
    drawThree();
  }

  function centerThreeScroll() {
    var sc = q('.three-plot-scroll');
    if (!sc) return;
    if (sc.scrollWidth > sc.clientWidth + 10) {
      sc.scrollLeft = Math.round((sc.scrollWidth - sc.clientWidth) * 0.58);
    }
  }

  function initThree() {
    var chips = q('#threeChips'), svg3 = q('#threeSvg'), list = q('#threeList');
    if (!chips || !svg3 || !list) return;
    threeEls = {
      chips: chips, status: q('#threeStatus'), svg: svg3,
      summary: q('#threeAxisSummary'), list: list, detail: q('#threeDetail')
    };
    chips.addEventListener('click', function (e) {
      if (!e.target.closest) return;
      var btn = e.target.closest('[data-three-dim]');
      if (!btn) return;
      var k = btn.dataset.threeDim, idx = state.three.indexOf(k);
      if (idx !== -1) {
        state.three.splice(idx, 1);
      } else if (state.three.length < 3) {
        state.three.push(k);
      } else {
        var old = state.three.shift();
        state.three.push(k);
        toast('已用“' + DATA.dims[k].name + '”替换 X 轴“' + DATA.dims[old].name + '”，Y / Z 轴前移');
      }
      drawThree();
      centerThreeScroll();
    });
    list.addEventListener('click', function (e) {
      if (!e.target.closest) return;
      var row = e.target.closest('[data-three-id]');
      if (!row) return;
      state.threeSelected = state.threeSelected === row.dataset.threeId ? null : row.dataset.threeId;
      drawThree();
    });
    function togglePoint(e) {
      if (!e.target.closest) return;
      var pt = e.target.closest('.tpoint');
      if (!pt) return;
      state.threeSelected = state.threeSelected === pt.dataset.id ? null : pt.dataset.id;
      drawThree();
    }
    svg3.addEventListener('click', togglePoint);
    svg3.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      if (e.target.closest && e.target.closest('.tpoint')) { e.preventDefault(); togglePoint(e); }
    });
    drawThree();
    centerThreeScroll();
    window.addEventListener('resize', centerThreeScroll);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
