function installPropertyRecords(savePropertyLocations) {
  const collections = [
    { key: 'maintenance', history: 'work', label: 'Work Orders', location: row => row.location },
    { key: 'inspections', history: 'inspections', label: 'Inspections', location: row => row.area },
    { key: 'violations', history: 'violations', label: 'Violations', location: row => row.unit ? `Unit ${row.unit}` : '' },
    { key: 'projects', history: 'projects', label: 'Projects', location: row => row.location || row.area || row.property }
  ];

  // Location names are derived from other records. Store the directory edits
  // separately so a rename or removal does not rewrite historical records.
  function readOverrides() {
    const stored = state.meta?.propertyLocationOverrides ?? {};
    return new Map(Object.entries(stored).filter(([key, name]) => key && (name === null || (typeof name === 'string' && name.trim()))));
  }

  function locationFor(raw, overrides) {
    const originalName = canonicalProperty(raw);
    const originalKey = propertyKey(originalName);
    const exactKey = propertyKey(raw);
    const sourceKey = overrides.has(exactKey) ? exactKey : originalKey;
    const name = overrides.has(sourceKey) ? overrides.get(sourceKey) : originalName;
    return { sourceKey, name, redirected: name === null || propertyKey(name) !== originalKey };
  }

  buildPropertyIndex = function () {
    const overrides = readOverrides();
    const locations = new Map();
    for (const collection of collections) {
      for (const record of state[collection.key] || []) {
        const { name, sourceKey } = locationFor(collection.location(record), overrides);
        if (!name) continue;
        const key = propertyKey(name);
        if (!locations.has(key)) locations.set(key, { key, name, sources: new Set(), sourceKeys: new Set() });
        const entry = locations.get(key);
        if (overrides.has(sourceKey)) entry.name = name;
        entry.sources.add(collection.label);
        entry.sourceKeys.add(sourceKey);
      }
    }
    return [...locations.values()]
      .map(entry => ({ ...entry, type: propertyType(entry.name) }))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  };

  recordsForProperty = function (name) {
    const overrides = readOverrides();
    const key = propertyKey(name);
    const names = new Set([key]);
    for (const [sourceKey, displayName] of overrides) {
      if (propertyKey(displayName) === key) names.add(sourceKey);
    }

    const history = {};
    for (const collection of collections) {
      history[collection.history] = (state[collection.key] || []).map((record, index) => ({ ...record, _i: index }))
        .filter(record => {
          const raw = collection.location(record);
          const location = locationFor(raw, overrides);
          if (location.redirected) return propertyKey(location.name) === key;
          if (propertyKey(location.name) === key) return true;
          const projectText = collection.key === 'projects' ? textOf(record) : '';
          for (const candidate of names) {
            if (propertyMatches(raw, candidate) || projectText.includes(candidate)) return true;
          }
          return false;
        });
    }
    return history;
  };

  function openEditor(key) {
    const locations = new Map(buildPropertyIndex().map(entry => [entry.key, entry]));
    const location = locations.get(key);
    if (!location) return;
    const overrides = readOverrides();
    const baseRevision = cloudBaseRevision();
    const dialog = document.createElement('dialog');
    dialog.id = 'bppPropertyRecordEditor';
    dialog.className = 'modal';
    dialog.style.width = 'min(560px, 94vw)';
    dialog.setAttribute('aria-labelledby', 'bppPropertyEditorTitle');
    dialog.innerHTML = `<form>
      <div class="modalHeader"><h2 id="bppPropertyEditorTitle">Edit Property</h2></div>
      <div class="formGrid" style="grid-template-columns: 1fr">
        <label>Property / location name<input required aria-describedby="bppPropertyEditorHint"></label>
        <div id="bppPropertyEditorHint" class="muted" aria-live="polite"></div>
        <div role="alert" style="color: var(--red)" hidden></div>
      </div>
      <div class="modalActions" style="display: flex; justify-content: space-between; flex-wrap: wrap">
        <button type="button" class="danger" data-remove>Delete from Property Records</button>
        <div class="actions"><button type="button" class="secondary" data-cancel>Cancel</button><button type="submit">Save name</button></div>
      </div>
    </form>`;
    const form = dialog.querySelector('form');
    const input = form.querySelector('input');
    const hint = form.querySelector('#bppPropertyEditorHint');
    const error = form.querySelector('[role="alert"]');
    const remove = form.querySelector('[data-remove]');
    const cancel = form.querySelector('[data-cancel]');
    const submit = form.querySelector('[type="submit"]');
    let saving = false;

    function destination() {
      let name = cleanPropertyName(input.value);
      if (/^(?:unit\s*#?\s*)?\d{1,3}$/i.test(name)) name = canonicalProperty(name);
      const targetKey = propertyKey(name);
      const existing = locations.get(targetKey) || locations.get(propertyKey(overrides.get(targetKey)));
      return existing && existing.key !== key ? { name: existing.name, merge: true } : { name, merge: false };
    }

    function updateHint() {
      const next = destination();
      hint.textContent = next.merge
        ? `Combine the linked history under “${next.name}”.`
        : 'Enter a new name or use an existing name to combine duplicate locations.';
      submit.textContent = next.merge ? 'Merge locations' : 'Save name';
      submit.disabled = saving || !next.name || next.name === location.name;
    }

    async function save(name, reason) {
      if (saving) return;
      const next = new Map(overrides);
      for (const [sourceKey, displayName] of overrides) {
        if (propertyKey(displayName) === key) next.set(sourceKey, name);
      }
      for (const sourceKey of location.sourceKeys) next.set(sourceKey, name);
      if (!overrides.has(key) && propertyKey(canonicalProperty(location.name)) === key) next.set(key, name);

      saving = true;
      error.hidden = true;
      input.disabled = remove.disabled = cancel.disabled = submit.disabled = true;
      try {
        if (await savePropertyLocations(Object.fromEntries(next), reason, baseRevision)) {
          dialog.close();
          document.getElementById('propertySearch')?.focus();
          return;
        }
        error.textContent = 'The Suite could not confirm the save. Reopen the location to check the latest version.';
        error.hidden = false;
      } catch (err) {
        error.textContent = err.message;
        error.hidden = false;
      } finally {
        saving = false;
        input.disabled = remove.disabled = cancel.disabled = false;
        updateHint();
      }
    }

    input.value = location.name;
    input.addEventListener('input', updateHint);
    form.addEventListener('submit', event => {
      event.preventDefault();
      const { name, merge } = destination();
      if (!name || name === location.name) return;
      const reason = merge ? `Merged property location ${location.name} into ${name}` : `Renamed property location ${location.name} to ${name}`;
      save(name, reason);
    });
    remove.addEventListener('click', () => {
      if (!confirm(`Remove “${location.name}” from Property Records?\n\nIts history will still be available in Work Orders, Inspections, Violations, and Projects.`)) return;
      save(null, `Removed property location ${location.name} from Property Records`);
    });
    cancel.addEventListener('click', () => dialog.close());
    dialog.addEventListener('cancel', event => { if (saving) event.preventDefault(); });
    dialog.addEventListener('close', () => dialog.remove(), { once: true });
    updateHint();
    document.body.append(dialog);
    dialog.showModal();
    input.focus();
    input.select();
  }

  const renderDetail = renderPropertyDetail;
  renderPropertyDetail = function (name) {
    renderDetail(name);
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.textContent = 'Edit Property';
    edit.addEventListener('click', () => openEditor(propertyKey(name)));
    document.getElementById('backProperties').after(edit);
  };
}
