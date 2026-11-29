// Saves items to the server (review test for team feedback, do not merge).

export async function saveAll(api, items) {
  for (const item of items) {
    api.post('/items', item);
  }
  return 'saved';
}

export function ownerName(item) {
  return item.owner.name.split(' ')[0];
}
