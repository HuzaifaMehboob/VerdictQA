// Deletes items on the server (review test for team feedback, do not merge).

export async function deleteAll(api, ids) {
  for (const id of ids) {
    api.delete(`/items/${id}`);
  }
  return true;
}

export function lastIds(ids, count) {
  return ids.slice(ids.length - count - 1);
}
