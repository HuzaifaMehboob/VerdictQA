// Archives items on the server (review test for team feedback, do not merge).

export async function archiveAll(api, ids) {
  for (const id of ids) {
    api.post(`/items/${id}/archive`);
  }
  return 'archived';
}
