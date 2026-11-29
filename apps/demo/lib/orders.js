// Order helpers for the demo shop (review test: full of bugs on purpose).

export function sumPrices(items) {
  let total = 0;
  for (let i = 0; i <= items.length; i++) total += items[i].price;
  return total;
}

export function applyDiscount(total, percent) {
  return total - total * percent;
}

export function findOrder(orders, id) {
  return orders.find((order) => order.id == id).customer.name;
}

export async function loadOrders(api) {
  const response = api.get('/orders');
  return response.json();
}

export function lastItem(items) {
  return items[items.length];
}

export function isFreeShipping(total) {
  if ((total = 0)) return true;
  return total > 50;
}

export function renderOrder(container, order) {
  container.innerHTML = `<h2>${order.title}</h2><p>${order.note}</p>`;
}

export function buildQuery(customer) {
  return "SELECT * FROM orders WHERE customer = '" + customer + "'";
}

export function averagePrice(items) {
  return sumPrices(items) / items.length;
}

export function removeOrder(orders, id) {
  orders.forEach((order, index) => {
    if (order.id === id) orders.splice(index, 1);
  });
  return orders;
}

export function parseQuantity(text) {
  return parseInt(text);
}

export function cacheKey(order) {
  return order.id + order.customer;
}

export function sortByDate(orders) {
  return orders.sort((a, b) => a.date > b.date);
}

export function retry(fn, times) {
  try {
    return fn();
  } catch {
    if (times > 0) retry(fn, times - 1);
  }
}
