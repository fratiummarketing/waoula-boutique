'use strict';

const apparelSizes = ['XS', 'S', 'M', 'L', 'XL', 'XXL', 'XXXL', 'Unique'];
const sizeChoices = new Map();
const selectedSizes = new Set();
const sizeGalleries = new Map();
const previousVariants = new Map();
let originalSizeGalleries = {};
let editingGallery = null;

const sizeKey = value => String(value ?? '').trim().toLowerCase();
const variantKey = (size, color) => JSON.stringify([sizeKey(size), sizeKey(color)]);
const stockValue = value => Math.max(0, Math.trunc(Number(value) || 0));

function storedGallery(urls) {
  return Array.isArray(urls) ? urls.filter(url => typeof url === 'string' && url.trim()).map(url => ({url})) : [];
}

function newVariant(values = {}) {
  return {
    id: values.id ?? null,
    size: values.size ?? 'Unique',
    color: values.color ?? 'Standard',
    stock: stockValue(values.stock),
    sku: values.sku ?? '',
    active: values.active !== false,
    price_override: values.price_override == null ? null : Number(values.price_override),
    images: storedGallery(values.image_gallery)
  };
}

function addSizeChoice(value, select = false) {
  const size = value.trim();
  if (!size) return;
  const key = sizeKey(size);
  if (!sizeChoices.has(key)) sizeChoices.set(key, size);
  if (select) selectedSizes.add(key);
}

function renderSizeChoices() {
  $('variantSizes').innerHTML = [...sizeChoices].map(([key, size]) =>
    `<label class="size-choice"><input type="checkbox" value="${escAttr(key)}" ${selectedSizes.has(key) ? 'checked' : ''}><span>${escAttr(size)}</span></label>`
  ).join('');
}

function syncVariantDerivedFields() {
  const total = currentVariants.reduce((sum, variant) => sum + stockValue(variant.stock), 0);
  const sizes = [...new Set(currentVariants.map(variant => variant.size.trim()).filter(Boolean))];
  const colors = [...new Set(currentVariants.map(variant => variant.color.trim()).filter(Boolean))];
  $('stock').value = total;
  $('sizes').value = sizes.join(', ');
  $('colors').value = colors.join(', ');
  const outOfStock = currentVariants.filter(variant => variant.active && !variant.stock).length;
  $('variantSummary').textContent = `${currentVariants.length} variante(s) · Stock total : ${total} · En rupture : ${outOfStock}`;

  const currentSize = $('sizeGallerySelect').value;
  const available = new Map(sizes.map(size => [sizeKey(size), size]));
  for (const size of sizeGalleries.keys()) available.set(sizeKey(size), size);
  $('sizeGallerySelect').replaceChildren(new Option('Sélectionner une taille', ''));
  for (const size of available.values()) $('sizeGallerySelect').add(new Option(size, size));
  $('sizeGallerySelect').value = [...available.values()].includes(currentSize) ? currentSize : '';
  $('openSizeGallery').disabled = !$('sizeGallerySelect').value;
}

function renderVariantStock(index) {
  const variant = currentVariants[index];
  const badge = $('variantRows').querySelector(`[data-stock-badge="${index}"]`);
  badge.textContent = !variant.active ? 'Inactive' : variant.stock ? 'En stock' : 'Rupture';
  badge.dataset.status = !variant.active ? 'inactive' : variant.stock ? 'available' : 'empty';
}

function renderVariantRows() {
  closeVariantGallery(false);
  const rows = $('variantRows');
  rows.innerHTML = currentVariants.length ? currentVariants.map((variant, index) => `
    <div class="variant-editor-row" data-variant-row="${index}">
      <label>Taille<input data-variant-field="size" value="${escAttr(variant.size)}" maxlength="40" required></label>
      <label>Couleur<input data-variant-field="color" value="${escAttr(variant.color)}" maxlength="60" required></label>
      <label>Stock<input type="number" min="0" max="2147483647" step="1" data-variant-field="stock" value="${variant.stock}" required></label>
      <label>Prix (€)<input type="number" min="0" max="99999999.99" step=".01" data-variant-field="price_override" value="${variant.price_override ?? ''}" placeholder="Prix produit"></label>
      <label>SKU<input data-variant-field="sku" value="${escAttr(variant.sku)}"></label>
      <div class="variant-editor-actions">
        <label class="variant-visible"><input type="checkbox" data-variant-field="active" ${variant.active ? 'checked' : ''}> Active</label>
        <span class="variant-stock" data-stock-badge="${index}"></span>
        <button class="btn secondary" type="button" data-variant-action="photos" aria-label="Photos de la variante ${index + 1}">Photos (${variant.images.length})</button>
        ${variant.id || variant.insertAttempt ? '' : '<button class="btn secondary" type="button" data-variant-action="remove">Retirer</button>'}
      </div>
    </div>`).join('') : '<p class="note">Sélectionnez des tailles et générez les combinaisons pour commencer.</p>';
  currentVariants.forEach((variant, index) => renderVariantStock(index));
  syncVariantDerivedFields();
}

function resetVariantEditor(variants = [], product = null, originals = []) {
  closeVariantGallery(false);
  for (const variant of currentVariants) releaseGallery(variant.images);
  for (const images of sizeGalleries.values()) releaseGallery(images);
  currentVariants = variants;
  previousVariants.clear();
  for (const variant of originals) previousVariants.set(variant.id, variant);
  originalSizeGalleries = product?.size_image_galleries || {};
  sizeGalleries.clear();
  for (const [size, urls] of Object.entries(originalSizeGalleries)) sizeGalleries.set(size, storedGallery(urls));
  sizeChoices.clear();
  selectedSizes.clear();
  for (const size of apparelSizes) addSizeChoice(size);
  for (const size of Array.isArray(product?.sizes) ? product.sizes : []) addSizeChoice(String(size), true);
  for (const variant of currentVariants) addSizeChoice(variant.size, true);
  const productColors = Array.isArray(product?.colors) ? product.colors : [];
  const colors = [...new Set([...currentVariants.map(variant => variant.color.trim()), ...productColors])];
  $('variantColors').value = colors.filter(Boolean).join(', ');
  $('customVariantSize').value = '';
  $('shoeSizeFrom').value = '';
  $('shoeSizeTo').value = '';
  $('bulkVariantStock').value = '';
  $('bulkVariantPrice').value = '';
  variantFeedback('');
  renderSizeChoices();
  renderVariantRows();
}

function variantFeedback(text, error = false) {
  $('variantFeedback').textContent = text;
  $('variantFeedback').classList.toggle('variant-error', error);
}

function generateVariants() {
  if (!selectedSizes.size) return variantFeedback('Sélectionnez les tailles à combiner.', true);
  const colors = $('variantColors').value.split(',').map(color => color.trim()).filter(Boolean);
  if (!colors.length) colors.push('Standard');
  if (colors.some(color => color.length > 60)) return variantFeedback('Une couleur doit contenir au maximum 60 caractères.', true);
  const combinations = new Set(currentVariants.map(variant => variantKey(variant.size, variant.color)));
  const usedSizes = new Map(currentVariants.map(variant => [sizeKey(variant.size), variant.size.trim()]));
  const usedColors = new Map(currentVariants.map(variant => [sizeKey(variant.color), variant.color.trim()]));
  const additions = [];
  for (const key of selectedSizes) {
    const size = usedSizes.get(key) || sizeChoices.get(key);
    for (const requestedColor of colors) {
      const color = usedColors.get(sizeKey(requestedColor)) || requestedColor;
      const combination = variantKey(size, color);
      if (combinations.has(combination)) continue;
      combinations.add(combination);
      additions.push(newVariant({size, color}));
    }
  }
  if (additions.length > 500) return variantFeedback('Générez au maximum 500 combinaisons à la fois.', true);
  currentVariants.push(...additions);
  renderVariantRows();
  variantFeedback(additions.length
    ? `${additions.length} combinaison(s) ajoutée(s). Les variantes existantes sont conservées.`
    : 'Ces combinaisons existent déjà.');
}

function applyVariantBulk() {
  const stock = $('bulkVariantStock');
  const price = $('bulkVariantPrice');
  if (!currentVariants.length) return variantFeedback('Ajoutez des variantes avant une modification groupée.', true);
  if (!stock.value && !price.value) return variantFeedback('Indiquez le stock ou le prix à appliquer.', true);
  if (!stock.checkValidity() || !price.checkValidity()) return variantFeedback('Indiquez un stock entier et un prix valides.', true);
  if (!confirm(`Appliquer les valeurs indiquées aux ${currentVariants.length} variantes, y compris les variantes inactives ?`)) return;
  for (const variant of currentVariants) {
    if (stock.value) variant.stock = Number(stock.value);
    if (price.value) variant.price_override = Number(price.value);
  }
  stock.value = '';
  price.value = '';
  renderVariantRows();
  variantFeedback('Modifications groupées préparées. Enregistrez le produit pour les appliquer.');
}

async function fetchProductVariants(product) {
  const result = await sb.from('product_variants').select('*').eq('product_id', product.id).order('created_at', {ascending: true});
  if (result.error) throw result.error;
  const originals = result.data || [];
  if (originals.length) return {variants: originals.map(newVariant), originals};
  const legacy = Array.isArray(product.variants) ? product.variants : [];
  if (legacy.length) {
    return {variants: legacy.map(variant => newVariant({...variant, id: null})), originals};
  }
  return {
    variants: [newVariant({size: product.sizes?.[0], color: product.colors?.[0], stock: product.stock, sku: product.sku})],
    originals
  };
}

function validateProductVariants() {
  if (!currentVariants.length) throw Error('Ajoutez au moins une variante.');
  const total = currentVariants.reduce((sum, variant) => sum + variant.stock, 0);
  if (total > 2147483647) throw Error('Le stock total dépasse la capacité de stockage du catalogue.');
  const seen = new Set();
  for (const variant of currentVariants) {
    variant.size = variant.size.trim();
    variant.color = variant.color.trim();
    variant.sku = variant.sku.trim();
    if (!variant.size || !variant.color) throw Error('Renseignez la taille et la couleur de chaque variante.');
    const key = variantKey(variant.size, variant.color);
    if (seen.has(key)) throw Error(`Variante en double : ${variant.size} / ${variant.color}.`);
    seen.add(key);
  }
}

function sameGallery(a, b) {
  return JSON.stringify(a ?? []) === JSON.stringify(b ?? []);
}

async function ensureVariantSchema() {
  const hasVariantChanges = currentVariants.some(variant => {
    const original = previousVariants.get(variant.id);
    return variant.price_override !== (original?.price_override == null ? null : Number(original.price_override))
      || !sameGallery(variant.images.map(image => image.url), original?.image_gallery);
  });
  const hasSizeGalleryChanges = JSON.stringify(serializeSizeGalleries()) !== JSON.stringify(originalSizeGalleries);
  const checks = [];
  if (hasVariantChanges) checks.push(sb.from('product_variants').select('image_gallery,price_override').limit(0));
  if (hasSizeGalleryChanges) checks.push(sb.from('products').select('size_image_galleries').limit(0));
  for (const result of await Promise.all(checks)) {
    if (['42703', 'PGRST204'].includes(result.error?.code)) {
      throw Error('Les prix et photos de variantes nécessitent la migration Supabase. Les données saisies sont encore dans le formulaire.');
    }
    if (result.error) throw result.error;
  }
}

async function recoverVariantInsert(variant, productId) {
  if (!variant.insertAttempt || variant.id) return;
  const result = await sb.from('product_variants').select('*')
    .eq('id', variant.insertAttempt.id).eq('product_id', productId).maybeSingle();
  if (result.error) throw result.error;
  if (!result.data) return;

  const attempted = newVariant(variant.insertAttempt);
  const saved = newVariant(result.data);
  const changes = {};
  const value = (row, key) => JSON.stringify(key === 'images' ? row.images.map(image => image.url) : row[key]);
  for (const key of ['size', 'color', 'stock', 'sku', 'active', 'price_override', 'images']) {
    const initial = value(attempted, key);
    const actual = value(saved, key);
    if (actual === initial) continue;
    const draft = value(variant, key);
    if (draft !== initial && draft !== actual) {
      throw Error(`La variante ${variant.size} / ${variant.color} a changé. Rechargez le produit avant de réessayer.`);
    }
    changes[key] = saved[key];
  }
  Object.assign(variant, changes, {id: saved.id});
  delete variant.insertAttempt;
  previousVariants.set(saved.id, result.data);
  needsVariantMirror = true;
}

async function saveProductVariants(productId) {
  for (const variant of currentVariants) {
    await recoverVariantInsert(variant, productId);
    const original = previousVariants.get(variant.id);
    const images = variant.images.map(image => image.url);
    const row = {
      size: variant.size, color: variant.color, sku: variant.sku || null, stock: variant.stock, active: variant.active
    };
    if (variant.price_override !== (original?.price_override == null ? null : Number(original.price_override))) {
      row.price_override = variant.price_override;
    }
    if (!sameGallery(images, original?.image_gallery)) row.image_gallery = images;
    if (original) {
      const previous = {
        size: String(original.size ?? '').trim(),
        color: String(original.color ?? '').trim(),
        sku: String(original.sku ?? '').trim() || null,
        stock: stockValue(original.stock),
        active: original.active !== false
      };
      for (const key of Object.keys(previous)) {
        if (row[key] === previous[key]) delete row[key];
      }
    }
    if (!Object.keys(row).length) continue;

    const table = sb.from('product_variants');
    let query;
    if (original) {
      query = table.update({...row, updated_at: new Date().toISOString()}).eq('id', variant.id).eq('product_id', productId);
      if (original.updated_at != null) query = query.eq('updated_at', original.updated_at);
      if ('stock' in row) query = query.eq('stock', original.stock);
    } else {
      variant.insertAttempt = {...row, id: variant.insertAttempt?.id || crypto.randomUUID(), product_id: productId};
      query = table.insert(variant.insertAttempt);
    }
    const result = await query.select('*').maybeSingle();
    if (result.error) {
      if (!original && result.status >= 400 && result.status < 500) delete variant.insertAttempt;
      if (result.error.code === '23505') {
        throw Error(`La variante ${variant.size} / ${variant.color} existe déjà. Rechargez le produit avant de réessayer.`);
      }
      throw result.error;
    }
    if (!result.data) throw Error(`La variante ${variant.size} / ${variant.color} a changé. Rechargez le produit avant de réessayer.`);
    variant.id = result.data.id;
    delete variant.insertAttempt;
    previousVariants.set(variant.id, result.data);
    if (!original || ['size', 'color', 'sku', 'stock'].some(key => key in row)) needsVariantMirror = true;
  }
}

async function currentVariantMirror(productId) {
  const read = await sb.from('product_variants').select('size,color,stock,sku').eq('product_id', productId).order('created_at', {ascending: true});
  if (read.error) throw read.error;
  const variants = (read.data || []).map(({size, color, stock, sku}) => ({size, color, stock, sku: sku || ''}));
  return {
    stock: variants.reduce((sum, variant) => sum + stockValue(variant.stock), 0),
    sizes: [...new Set(variants.map(variant => variant.size).filter(Boolean))],
    colors: [...new Set(variants.map(variant => variant.color).filter(Boolean))],
    variants
  };
}

function initVariantEditor() {
  $('variantSizes').addEventListener('change', event => {
    const input = event.target;
    if (input.checked) selectedSizes.add(input.value);
    else selectedSizes.delete(input.value);
  });
  $('selectAllSizes').onclick = () => {
    for (const key of sizeChoices.keys()) selectedSizes.add(key);
    renderSizeChoices();
  };
  $('clearSizes').onclick = () => {
    selectedSizes.clear();
    renderSizeChoices();
  };
  const customSize = $('customVariantSize');
  function addCustomSize() {
    if (!customSize.value.trim()) return variantFeedback('Indiquez la taille à ajouter.', true);
    addSizeChoice(customSize.value, true);
    customSize.value = '';
    renderSizeChoices();
    variantFeedback('');
    customSize.focus();
  }
  $('addCustomSize').onclick = addCustomSize;
  customSize.addEventListener('keydown', event => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    addCustomSize();
  });
  $('addShoeSizes').onclick = () => {
    const from = $('shoeSizeFrom');
    const to = $('shoeSizeTo');
    if (!from.value || !to.value || !from.checkValidity() || !to.checkValidity() || Number(from.value) > Number(to.value)) {
      return variantFeedback('Indiquez une plage de pointures croissante, de 1 à 80.', true);
    }
    for (let size = Number(from.value); size <= Number(to.value); size += 1) addSizeChoice(String(size), true);
    renderSizeChoices();
    variantFeedback('');
  };
  $('generateVariants').onclick = generateVariants;
  $('addVariantBtn').onclick = () => {
    currentVariants.push(newVariant({size: '', color: ''}));
    renderVariantRows();
    $('variantRows').lastElementChild.querySelector('[data-variant-field="size"]').focus();
  };
  $('applyVariantBulk').onclick = applyVariantBulk;
  const rows = $('variantRows');
  rows.addEventListener('input', event => {
    const field = event.target.dataset.variantField;
    if (!field) return;
    const index = Number(event.target.closest('[data-variant-row]').dataset.variantRow);
    const variant = currentVariants[index];
    const input = event.target;
    if (field === 'active') variant.active = input.checked;
    else if (field === 'stock') variant.stock = stockValue(input.value);
    else if (field === 'price_override') variant.price_override = input.value === '' ? null : Number(input.value);
    else variant[field] = input.value;
    renderVariantStock(index);
    syncVariantDerivedFields();
  });
  rows.addEventListener('click', event => {
    const button = event.target.closest('[data-variant-action]');
    if (!button) return;
    const index = Number(button.closest('[data-variant-row]').dataset.variantRow);
    const variant = currentVariants[index];
    if (button.dataset.variantAction === 'photos') {
      openVariantGallery(variant.images, `${variant.size || 'Sans taille'} / ${variant.color || 'Sans couleur'}`, button);
    } else if (!variant.id && !variant.insertAttempt) {
      releaseGallery(variant.images);
      currentVariants.splice(index, 1);
      renderVariantRows();
    }
  });
  $('sizeGallerySelect').onchange = () => {$('openSizeGallery').disabled = !$('sizeGallerySelect').value};
  $('openSizeGallery').onclick = event => {
    const size = $('sizeGallerySelect').value;
    if (!size) return;
    if (!sizeGalleries.has(size)) sizeGalleries.set(size, []);
    openVariantGallery(sizeGalleries.get(size), `Taille ${size}`, event.currentTarget);
  };
  initVariantGallery();
}

const acceptedVariantTypes = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const maximumImageSize = 10 * 1024 * 1024;

function releaseGallery(images) {
  for (const image of images) if (image.preview) URL.revokeObjectURL(image.preview);
}

function safeGalleryUrl(value) {
  try {
    const url = new URL(value, location.href);
    return ['http:', 'https:'].includes(url.protocol) ? url.href : '';
  } catch {
    return '';
  }
}

function openVariantGallery(images, title, button) {
  editingGallery = {images, button};
  $('variantGalleryTitle').textContent = `Photos · ${title}`;
  $('variantGalleryFeedback').textContent = '';
  $('variantGallery').classList.remove('hidden');
  renderVariantGallery();
  $('variantGalleryTitle').focus();
}

function closeVariantGallery(restoreFocus = true) {
  if (!editingGallery) return;
  const {images, button} = editingGallery;
  editingGallery = null;
  $('variantGallery').classList.add('hidden');
  $('variantGalleryItems').replaceChildren();
  if (button.dataset.variantAction === 'photos') button.textContent = `Photos (${images.length})`;
  if (restoreFocus) button.focus();
}

function renderVariantGallery() {
  const {images, button} = editingGallery;
  $('variantGalleryItems').innerHTML = images.length ? images.map((image, index) => {
    const source = image.preview || safeGalleryUrl(image.url);
    return `<li class="variant-gallery-item" data-image-index="${index}">
      ${source ? `<img src="${escAttr(source)}" alt="Photo ${index + 1}" loading="lazy">` : '<span class="note">Aperçu indisponible</span>'}
      ${index === 0 ? '<strong>Principale</strong>' : `<button class="btn secondary" type="button" data-image-action="primary" aria-label="Définir la photo ${index + 1} comme principale">Définir principale</button>`}
      <div class="variant-gallery-controls">
        <button class="btn secondary" type="button" data-image-action="earlier" aria-label="Avancer la photo ${index + 1}" ${index === 0 ? 'disabled' : ''}>←</button>
        <button class="btn secondary" type="button" data-image-action="later" aria-label="Reculer la photo ${index + 1}" ${index === images.length - 1 ? 'disabled' : ''}>→</button>
        <button class="btn secondary" type="button" data-image-action="remove" aria-label="Retirer la photo ${index + 1}">Retirer</button>
      </div>
    </li>`;
  }).join('') : '<li class="note">Les photos du produit seront utilisées si aucune photo spécifique ne correspond.</li>';
  if (button.dataset.variantAction === 'photos') button.textContent = `Photos (${images.length})`;
}

function addGalleryFiles(files) {
  if (!editingGallery) return;
  const images = editingGallery.images;
  let added = 0;
  let rejected = 0;
  for (const file of files) {
    if (!acceptedVariantTypes.has(file.type) || !file.size || file.size > 2 * maximumImageSize) {
      rejected += 1;
      continue;
    }
    const duplicate = images.some(image => image.file?.name === file.name && image.file?.size === file.size && image.file?.lastModified === file.lastModified);
    if (duplicate) continue;
    images.push({file, preview: URL.createObjectURL(file)});
    added += 1;
  }
  renderVariantGallery();
  const result = [added ? `${added} photo(s) ajoutée(s).` : 'Aucune nouvelle photo ajoutée.'];
  if (rejected) result.push(`${rejected} fichier(s) refusé(s). Formats : JPEG, PNG, WebP, GIF. Maximum : 20 Mo par fichier source.`);
  $('variantGalleryFeedback').textContent = result.join(' ');
}

function initVariantGallery() {
  $('closeVariantGallery').onclick = () => closeVariantGallery();
  const fileInput = $('variantGalleryFiles');
  fileInput.onchange = () => {
    addGalleryFiles(fileInput.files);
    fileInput.value = '';
  };
  const dropZone = $('variantDropZone');
  dropZone.ondragover = event => {
    event.preventDefault();
    dropZone.classList.add('drag');
  };
  dropZone.ondragleave = () => dropZone.classList.remove('drag');
  dropZone.ondrop = event => {
    event.preventDefault();
    dropZone.classList.remove('drag');
    addGalleryFiles(event.dataTransfer.files);
  };
  const items = $('variantGalleryItems');
  items.onclick = event => {
    const button = event.target.closest('[data-image-action]');
    if (!button || !editingGallery) return;
    const index = Number(button.closest('[data-image-index]').dataset.imageIndex);
    const action = button.dataset.imageAction;
    const {images} = editingGallery;
    const [image] = images.splice(index, 1);
    let next = index;
    if (action === 'remove') {
      releaseGallery([image]);
      next = Math.min(index, images.length - 1);
    } else {
      next = {earlier: index - 1, later: index + 1, primary: 0}[action];
      images.splice(next, 0, image);
    }
    renderVariantGallery();
    const card = items.querySelector(`[data-image-index="${next}"]`);
    const focus = card?.querySelector(`[data-image-action="${action}"]:not(:disabled)`) || card?.querySelector('button:not(:disabled)') || fileInput;
    focus.focus();
  };
}

async function compressVariantImage(file) {
  if (file.type === 'image/gif') {
    if (file.size > maximumImageSize) throw Error(`Le GIF ${file.name} dépasse 10 Mo.`);
    return file;
  }
  const canvas = document.createElement('canvas');
  let optimized;
  let bitmap;
  let preview;
  try {
    try {
      bitmap = await createImageBitmap(file);
    } catch {
      preview = URL.createObjectURL(file);
      bitmap = new Image();
      bitmap.src = preview;
      await bitmap.decode();
    }
    const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const encoded = await new Promise(resolve => canvas.toBlob(resolve, 'image/webp', 0.84));
    if (encoded && (scale < 1 || encoded.size < file.size)) {
      const extension = encoded.type === 'image/webp' ? 'webp' : 'png';
      optimized = new File([encoded], file.name.replace(/\.[^.]+$/, '') + '.' + extension, {type: encoded.type});
    }
  } finally {
    bitmap?.close?.();
    if (preview) URL.revokeObjectURL(preview);
  }
  const result = optimized || file;
  if (result.size > maximumImageSize) throw Error(`L’image ${file.name} dépasse 10 Mo après optimisation.`);
  return result;
}

async function persistVariantGalleries() {
  const galleries = [...currentVariants.map(variant => variant.images), ...sizeGalleries.values()];
  for (const images of galleries) {
    for (const image of images) {
      if (!image.file) continue;
      const optimized = await compressVariantImage(image.file);
      image.url = await upload(optimized, {cacheControl: '2592000', contentType: optimized.type});
      releaseGallery([image]);
      delete image.file;
      delete image.preview;
    }
  }
  if (editingGallery) renderVariantGallery();
}

function serializeSizeGalleries() {
  const saved = new Map(Object.entries(originalSizeGalleries));
  for (const [size, images] of sizeGalleries) {
    if (images.length) saved.set(size, images.map(image => image.url));
    else saved.delete(size);
  }
  return Object.fromEntries(saved);
}
