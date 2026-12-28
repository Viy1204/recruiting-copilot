import {
  allToggled,
  rangeSelection,
  isSameKeys,
  toggledKeys
} from "./listbox-range.js";
function createKeySelection(config) {
  const { keys, set, order, selectable } = config;
  let anchor = null;
  return {
    toggle(key, why) {
      if (!selectable(key)) {
        return;
      }
      const next = toggledKeys(keys(), key);
      if (set(next, why)) {
        anchor = { key, base: next };
      }
    },
    replace(key, why) {
      if (!selectable(key)) {
        return;
      }
      if (!isSameKeys(keys(), [key]) && !set([key], why)) {
        return;
      }
      anchor = { key, base: [key] };
    },
    extend(to, { from, additive }, why) {
      const list = order();
      if (!anchor || !list.includes(anchor.key)) {
        anchor = { key: from ?? to, base: keys() };
      }
      const next = rangeSelection(list, anchor, to, { additive, selectable });
      if (!isSameKeys(next, keys())) {
        set(next, why);
      }
    },
    toggleAll(why) {
      const next = allToggled(keys(), order().filter(selectable));
      if (!isSameKeys(next, keys())) {
        set(next, why);
      }
    },
    anchor: () => anchor?.key ?? null,
    setAnchor(key) {
      anchor = key === null ? null : { key, base: [...keys()] };
    },
    resetAnchor() {
      anchor = null;
    }
  };
}
function sameMembers(a, b) {
  const members = new Set(b);
  return a.length === b.length && a.every((key) => members.has(key));
}
function createSelection(context, options) {
  const { store } = context;
  const keys = () => store.get()[options.key] ?? [];
  const multiple = () => options.multiple?.() ?? false;
  const selectable = (key) => options.selectable?.(key) ?? true;
  let requested = null;
  const model = createKeySelection({
    keys,
    order: options.order,
    selectable,
    set(next, why) {
      requested = next;
      const done = options.set(next, why);
      if (!done) {
        requested = null;
      }
      return done;
    }
  });
  let previous = keys();
  context.onDestroy(
    store.subscribe(() => {
      const current = keys();
      if (current === previous) {
        return;
      }
      const kept = sameMembers(current, previous);
      previous = current;
      if (kept) {
        return;
      }
      const own = requested !== null && sameMembers(requested, current);
      requested = null;
      if (!own || !current.length) {
        model.resetAnchor();
      }
    })
  );
  return {
    isSelected: (key) => keys().includes(key),
    choose: (key, why) => model.replace(key, why),
    toggle(key, why) {
      if (multiple()) {
        return model.toggle(key, why);
      }
      if (!selectable(key)) {
        return;
      }
      if (isSameKeys(keys(), [key])) {
        model.toggle(key, why);
      } else {
        model.replace(key, why);
      }
    },
    extend(key, why) {
      if (!multiple()) {
        return model.replace(key, why);
      }
      model.extend(
        key,
        { from: why.from ?? null, additive: why.additive ?? true },
        why
      );
    },
    toggleAll(why) {
      if (multiple()) {
        model.toggleAll(why);
      }
    },
    anchor: model.anchor,
    setAnchor: model.setAnchor
  };
}
export {
  createKeySelection,
  createSelection
};
