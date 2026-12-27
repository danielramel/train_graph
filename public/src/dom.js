const STATE_CLASSES = new Set([
  'selected',
  'active',
  'is-error',
  'stop-yes',
  'stop-no',
  'graph-view',
]);

/**
 * Build a stable key for a node within its sibling list. State-only classes are
 * ignored so a class change updates the existing node instead of replacing it.
 * @param {Node} node
 * @returns {string | null}
 */
const getBaseKey = (node) => {
  if (node.nodeType !== Node.ELEMENT_NODE) return null;
  const element = /** @type {Element} */ (node);
  if (element.id) return `#${element.id}`;

  const tag = element.tagName.toLowerCase();
  const classes = (element.getAttribute('class') ?? '')
    .split(/\s+/)
    .filter((token) => token && !STATE_CLASSES.has(token))
    .join('.');

  for (const attribute of ['data-line-group', 'data-station-id', 'data-section-id', 'data-train-id', 'data-row-index']) {
    if (element.hasAttribute(attribute)) {
      return `${tag}.${classes}[${attribute}="${element.getAttribute(attribute)}"]`;
    }
  }
  if (tag === 'option') {
    return `option.${classes}[value="${element.getAttribute('value') ?? ''}"]`;
  }

  return `${tag}.${classes}`;
};

/**
 * @param {Node[]} nodes
 * @returns {(string | null)[]}
 */
const getKeys = (nodes) => {
  const occurrences = new Map();
  return nodes.map((node) => {
    const base = getBaseKey(node);
    if (base === null) return null;
    const occurrence = occurrences.get(base) ?? 0;
    occurrences.set(base, occurrence + 1);
    return occurrence === 0 ? base : `${base}#${occurrence}`;
  });
};

/**
 * @param {Node} target
 * @param {Node} source
 * @returns {boolean}
 */
const isCompatible = (target, source) => {
  if (target.nodeType !== source.nodeType) return false;
  if (target.nodeType !== Node.ELEMENT_NODE) return true;
  const targetElement = /** @type {Element} */ (target);
  const sourceElement = /** @type {Element} */ (source);
  return targetElement.tagName === sourceElement.tagName
    && targetElement.namespaceURI === sourceElement.namespaceURI;
};

/**
 * @param {Element} target
 * @param {Element} source
 */
const patchAttributes = (target, source) => {
  for (const attribute of [...target.attributes]) {
    if (!source.hasAttribute(attribute.name)) {
      target.removeAttribute(attribute.name);
      if (attribute.name === 'selected' && target instanceof HTMLOptionElement) {
        target.selected = false;
      }
    }
  }

  for (const attribute of [...source.attributes]) {
    const previousValue = target.hasAttribute(attribute.name)
      ? target.getAttribute(attribute.name)
      : null;
    if (previousValue === attribute.value) continue;

    if (attribute.namespaceURI) {
      target.setAttributeNS(attribute.namespaceURI, attribute.name, attribute.value);
    } else {
      target.setAttribute(attribute.name, attribute.value);
    }

    // Keep live form-control state in sync only when the rendered value really
    // changed. Untouched focused inputs keep whatever the user is typing.
    if (attribute.name === 'value' && target instanceof HTMLInputElement) {
      target.value = attribute.value;
    } else if (attribute.name === 'selected' && target instanceof HTMLOptionElement) {
      target.selected = true;
    }
  }
};

/**
 * @param {Node} target
 * @param {Node} source
 */
const patchNode = (target, source) => {
  if (target.nodeType === Node.ELEMENT_NODE) {
    const targetElement = /** @type {Element} */ (target);
    const sourceElement = /** @type {Element} */ (source);
    patchAttributes(targetElement, sourceElement);
    patchChildren(targetElement, [...sourceElement.childNodes]);
    return;
  }

  if (target.nodeValue !== source.nodeValue) {
    target.nodeValue = source.nodeValue;
  }
};

/**
 * @param {Node} parent
 * @param {Node[]} newNodes
 */
const patchChildren = (parent, newNodes) => {
  const oldNodes = [...parent.childNodes];
  const oldKeys = getKeys(oldNodes);
  const newKeys = getKeys(newNodes);
  const oldByKey = new Map();
  oldNodes.forEach((node, index) => {
    const key = oldKeys[index];
    if (key !== null && key !== undefined) oldByKey.set(key, node);
  });

  const used = new Set();
  const finalNodes = newNodes.map((newNode, index) => {
    const key = newKeys[index];
    let oldNode = null;

    if (key !== null && key !== undefined) {
      const candidate = oldByKey.get(key);
      if (candidate && isCompatible(candidate, newNode)) {
        oldNode = candidate;
        oldByKey.delete(key);
      }
    } else {
      const candidate = oldNodes[index];
      if (
        candidate
        && !used.has(candidate)
        && (oldKeys[index] === null || oldKeys[index] === undefined)
        && isCompatible(candidate, newNode)
      ) {
        oldNode = candidate;
      }
    }

    if (oldNode) {
      used.add(oldNode);
      patchNode(oldNode, newNode);
      return oldNode;
    }
    return document.importNode(newNode, true);
  });

  for (const oldNode of oldNodes) {
    if (!used.has(oldNode)) oldNode.parentNode?.removeChild(oldNode);
  }

  finalNodes.forEach((node, index) => {
    const current = parent.childNodes[index] ?? null;
    if (current !== node) parent.insertBefore(node, current);
  });
};

/**
 * Patch the rendered markup into the existing DOM tree instead of replacing
 * it wholesale. Existing elements, focus, caret position and scroll state stay
 * intact whenever their keyed structure has not changed.
 * @param {Element} root
 * @param {string} markup
 */
export const patchRoot = (root, markup) => {
  const template = document.createElement('template');
  template.innerHTML = markup.trim();
  patchChildren(root, [...template.content.childNodes]);
};
