import {$, api, app, bind, notify, pp, uploadAsset} from './common.js';

export function initCards(updateGenerate, currentFrameMs) {
  const source = app.project.source;
  if (!source) return;

  const panel = $('stepCards'), pages = $('cardPages');
  const field = (node, name) => node.querySelector('[name="' + name + '"]');
  const blocks = () => Array.from(pages.children);
  const rows = page => Array.from(page.querySelector('.material-items').children);
  const seconds = (page, name) => Math.round(field(page, name).valueAsNumber * 1000);
  const limit = Math.floor((source.durationMs - 1) / 100) / 10;
  let savedRev = source.preparation?.rev ?? 0, changes = 0, uploads = 0;

  function itemValue(row) {
    return {
      category: field(row, 'category').value, name: field(row, 'itemName').value.trim(),
      spec: field(row, 'spec').value.trim(), imageId: row.dataset.imageId || null
    };
  }
  function pageValue(page) {
    return {
      stepName: field(page, 'stepName').value.trim(), sourceMs: seconds(page, 'sourceTime'),
      durationMs: seconds(page, 'duration'), enabled: field(page, 'enabled').checked,
      items: rows(page).map(itemValue)
    };
  }
  function summary(page) {
    const items = rows(page).map(itemValue);
    page.querySelector('.page-title').textContent = field(page, 'stepName').value.trim() || '未命名';
    page.querySelector('.page-contents').textContent = [
      field(page, 'enabled').checked ? '' : '不在视频中显示',
      items.length ? items.map(item => item.name || (item.category === 'tool' ? '未命名工具' : '未命名材料')).join('、') : '还没添加材料或工具'
    ].filter(Boolean).join(' · ');
  }
  function syncList() {
    const list = blocks();
    $('noCardPages').hidden = list.length > 0;
    $('cardSaveBar').hidden = !list.length && !app.cardDirty;
    list.forEach((page, i) => {
      page.querySelector('.page-number').textContent = '第 ' + (i + 1) + ' 页';
      for (const [action, neighbor] of [['up',list[i - 1]],['down',list[i + 1]]]) {
        const button = page.querySelector('[data-action="' + action + '"]');
        button.disabled = !neighbor || seconds(page, 'sourceTime') !== seconds(neighbor, 'sourceTime');
        button.title = '调整同一开始时间的页序';
      }
      for (const row of rows(page)) {
        row.querySelector('.move-item').hidden = list.length < 2;
        const move = field(row, 'move');
        move.replaceChildren(new Option('选择目标页', ''));
        list.forEach((other, j) => {
          if (other !== page) move.add(new Option('第 ' + (j + 1) + ' 页', String(j)));
        });
      }
    });
  }
  function changed(page) {
    changes++;
    app.cardDirty = true;
    $('cardStatus').textContent = '有修改待保存';
    if (page) {
      page.dataset.rev = String(changes);
      page.querySelector('.card-proof').hidden = true;
      summary(page);
    }
  }
  function photo(row, imageId) {
    const img = row.querySelector('.card-thumb');
    row.dataset.imageId = imageId || '';
    if (imageId) img.src = '/api/media/assets/' + encodeURIComponent(imageId);
    else img.removeAttribute('src');
    img.hidden = !imageId;
    row.querySelector('.photo-picker span').textContent = imageId ? '换张照片' : '添加照片';
  }
  function addItem(page, item) {
    const row = $('cardItemTemplate').content.firstElementChild.cloneNode(true);
    field(row, 'category').value = item.category;
    field(row, 'itemName').value = item.name || '';
    field(row, 'itemName').placeholder = item.category === 'tool' ? '例如：钻头' : '例如：桶体';
    field(row, 'spec').value = item.spec || '';
    photo(row, item.imageId);
    page.querySelector('.material-items').append(row);
    return row;
  }
  function addPage(card) {
    const page = $('cardPageTemplate').content.firstElementChild.cloneNode(true);
    field(page, 'stepName').value = card.stepName;
    field(page, 'sourceTime').max = limit;
    field(page, 'sourceTime').value = card.sourceMs / 1000;
    field(page, 'duration').value = card.durationMs / 1000;
    field(page, 'enabled').checked = card.enabled;
    card.items.forEach(item => addItem(page, item));
    pages.append(page);
    summary(page);
    return page;
  }
  function validated(page) {
    const card = pageValue(page);
    const unnamed = rows(page).find(row => !field(row, 'itemName').value.trim());
    let invalid, message;
    if (!card.stepName) { invalid = field(page, 'stepName'); message = '请填一下页名。'; }
    else if (!(card.sourceMs >= 0 && card.sourceMs < source.durationMs)) { invalid = field(page, 'sourceTime'); message = '开始时间需要在原片范围内。'; }
    else if (!(card.durationMs >= 400 && card.durationMs <= 30000)) { invalid = field(page, 'duration'); message = '停留时间可以填 0.4 到 30 秒。'; }
    else if (unnamed) { invalid = field(unnamed, 'itemName'); message = '请填写材料或工具的名称。'; }
    if (invalid) {
      page.open = true;
      invalid.focus();
      throw Error(page.querySelector('.page-number').textContent + '：' + message);
    }
    return card;
  }
  function ready() {
    if (uploads) throw Error('照片正在上传，请稍等。');
  }
  bind('newCardPage', () => {
    const list = blocks();
    if (list.length >= 100) throw Error('最多可以添加 100 页。');
    const lastTime = list.length ? seconds(list.at(-1), 'sourceTime') : 0;
    const page = addPage({stepName: (app.project.station || app.project.name).slice(0, 50), sourceMs: Number.isFinite(lastTime) ? lastTime : 0, durationMs: 4000, enabled: true, items: []});
    page.open = true;
    changed(page);
    syncList();
    page.scrollIntoView({block: 'nearest'});
    const name = field(page, 'stepName');
    name.focus({preventScroll: true});
    name.select();
  });

  pages.oninput = event => {
    if (['photo','move'].includes(event.target.name)) return;
    const page = event.target.closest('.material-page');
    changed(page);
    if (event.target.name === 'sourceTime') syncList();
    if (event.target.name === 'category') {
      field(event.target.closest('.material-item'), 'itemName').placeholder = event.target.value === 'tool' ? '例如：钻头' : '例如：桶体';
    }
  };
  pages.onchange = async event => {
    const input = event.target, page = input.closest('.material-page'), row = input.closest('.material-item');
    if (input.name === 'move' && input.value !== '') {
      const target = pages.children[Number(input.value)];
      input.value = '';
      if (rows(target).length >= 6) return notify('目标页已经有 6 项了。', true);
      target.querySelector('.material-items').append(row);
      changed(page); changed(target); syncList();
    }
    if (input.name !== 'photo' || !input.files[0]) return;
    const file = input.files[0];
    input.disabled = true;
    uploads++;
    row.querySelector('.photo-picker span').textContent = '正在上传…';
    try {
      const asset = await uploadAsset(file, {kind: 'cardImage'});
      if (row.isConnected) { photo(row, asset.id); changed(row.closest('.material-page')); }
    } catch (error) {
      photo(row, row.dataset.imageId);
      notify(error.message, true);
    } finally {
      input.value = ''; input.disabled = false; uploads--;
    }
  };
  pages.onclick = async event => {
    const button = event.target.closest('button[data-action]');
    if (!button) return;
    const action = button.dataset.action, page = button.closest('.material-page');
    try {
      if (action === 'material' || action === 'tool') {
        if (rows(page).length >= 6) throw Error('这一页已有 6 项，可以新增一页。');
        const row = addItem(page, {category: action});
        changed(page); syncList(); field(row, 'itemName').focus();
      } else if (action === 'remove-item') {
        button.closest('.material-item').remove();
        changed(page);
      } else if (action === 'remove-page') {
        if (!confirm('删除这一页？保存清单后生效。')) return;
        const next = page.nextElementSibling || page.previousElementSibling;
        page.remove(); changed(); syncList();
        (next?.querySelector('summary') || $('newCardPage')).focus();
      } else if (action === 'up' || action === 'down') {
        if (action === 'up') pages.insertBefore(page, page.previousElementSibling);
        else pages.insertBefore(page.nextElementSibling, page);
        changed(page); syncList(); page.querySelector('summary').focus();
      } else if (action === 'time') {
        field(page, 'sourceTime').value = Math.min(limit, Math.round(currentFrameMs() / 100) / 10).toFixed(1);
        changed(page); syncList();
      } else if (action === 'preview') {
        ready();
        const card = validated(page), revision = page.dataset.rev;
        if (!card.items.length) throw Error('先在这一页添加材料或工具。');
        button.disabled = true;
        const png = await api(pp('/card-preview'), 'POST', {...card, assetId: source.id});
        if (page.isConnected && page.dataset.rev === revision) {
          const image = page.querySelector('.card-proof');
          image.src = png.url; image.hidden = false;
        }
      }
    } catch (error) { notify(error.message, true); }
    finally { if (action === 'preview') button.disabled = false; }
  };
  bind('saveCard', async () => {
    ready();
    const list = blocks(), cards = list.map(validated), revision = changes;
    const result = await api(pp('/preparation'), 'POST', {assetId: source.id, rev: savedRev, cards});
    source.preparation = result;
    savedRev = result.rev;
    if (revision === changes) {
      // The server orders pages by source time and keeps the order of ties.
      const sorted = list.slice().sort((a,b) => seconds(a,'sourceTime') - seconds(b,'sourceTime'));
      if (sorted.some((page, i) => page !== list[i])) pages.append(...sorted);
      app.cardDirty = false;
      $('cardStatus').textContent = '已保存';
      syncList();
    }
    updateGenerate();
    notify('材料清单已保存，共 ' + result.cards.length + ' 页。');
  });
  (source.preparation?.cards || []).forEach(addPage);
  syncList();
  panel.hidden = false;
}
