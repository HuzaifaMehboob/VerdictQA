// Tiny demo app for the QA agent to test: list, add, complete, delete with confirmation.
// Data lives in localStorage only, so nothing real is ever stored.

const STORAGE_KEY = 'qa-demo-items';
const MAX_LENGTH = 60;

const form = document.querySelector('#add-form');
const input = document.querySelector('#item-name');
const addButton = document.querySelector('#add-button');
const error = document.querySelector('#form-error');
const list = document.querySelector('#list');
const empty = document.querySelector('#empty');
const count = document.querySelector('#count');
const dialog = document.querySelector('#confirm');
const confirmName = document.querySelector('#confirm-name');

let items = load();
let pendingDeleteId = null;

function load() {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function save() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
}

function normalize(name) {
  return name.trim().replace(/\s+/g, ' ');
}

function showError(message) {
  error.textContent = message;
  error.hidden = !message;
  input.setAttribute('aria-invalid', message ? 'true' : 'false');
}

function render() {
  list.replaceChildren(
    ...items.map((item) => {
      const li = document.createElement('li');
      li.dataset.testid = 'item';
      li.dataset.id = item.id;
      li.classList.toggle('done', item.done);

      const label = document.createElement('label');
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.checked = item.done;
      checkbox.dataset.testid = 'item-toggle';
      checkbox.addEventListener('change', () => toggle(item.id));

      const name = document.createElement('span');
      name.textContent = item.name;
      name.dataset.testid = 'item-name';
      label.append(checkbox, name);

      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'icon';
      remove.textContent = 'Delete';
      remove.dataset.testid = 'item-delete';
      remove.setAttribute('aria-label', `Delete ${item.name}`);
      remove.addEventListener('click', () => askDelete(item.id));

      li.append(label, remove);
      return li;
    }),
  );

  empty.hidden = items.length > 0;
  const open = items.filter((item) => !item.done).length;
  count.textContent =
    items.length === 0
      ? ''
      : `${items.length} ${items.length === 1 ? 'item' : 'items'}, ${open} open`;
}

function add(rawName) {
  const name = normalize(rawName);
  if (!name) return;
  if (name.length > MAX_LENGTH) {
    showError(`Names can be at most ${MAX_LENGTH} characters.`);
    return;
  }
  if (items.some((item) => item.name.toLowerCase() === name.toLowerCase())) {
    showError(`“${name}” is already in the list.`);
    return;
  }
  items = [{ id: crypto.randomUUID(), name, done: false }, ...items];
  save();
  render();
  input.value = '';
  addButton.disabled = true;
  showError('');
  input.focus();
}

function toggle(id) {
  items = items.map((item) => (item.id === id ? { ...item, done: !item.done } : item));
  save();
  render();
}

function askDelete(id) {
  const item = items.find((candidate) => candidate.id === id);
  if (!item) return;
  pendingDeleteId = id;
  confirmName.textContent = item.name;
  dialog.showModal();
}

dialog.addEventListener('close', () => {
  // PLANTED BUG (week 3, session 4): confirming the delete does nothing.
  if (dialog.returnValue === 'delete' && pendingDeleteId) {
    save();
    render();
  }
  pendingDeleteId = null;
  dialog.returnValue = '';
  input.focus();
});

input.addEventListener('input', () => {
  addButton.disabled = normalize(input.value) === '';
  if (!error.hidden) showError('');
});

form.addEventListener('submit', (event) => {
  event.preventDefault();
  add(input.value);
});

render();
input.focus();
