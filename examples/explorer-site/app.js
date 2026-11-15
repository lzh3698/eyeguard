const CART_KEY = 'explorer-demo-cart';

function readCart() {
  try {
    const value = JSON.parse(localStorage.getItem(CART_KEY) || '[]');
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

function writeCart(items) {
  localStorage.setItem(CART_KEY, JSON.stringify(items));
  renderCartCount();
}

function renderCartCount() {
  const count = readCart().reduce((sum, item) => sum + Number(item.qty || 0), 0);
  document.querySelectorAll('[data-cart-count]').forEach((node) => {
    node.textContent = String(count);
  });
}

function addToCart(id, name, price) {
  const items = readCart();
  const existing = items.find((item) => item.id === id);
  if (existing) existing.qty += 1;
  else items.push({ id, name, price, qty: 1 });
  writeCart(items);
}

function renderCartPage() {
  const container = document.querySelector('#cart-items');
  if (container) {
    container.replaceChildren();
    const items = readCart();
    if (items.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'empty';
      empty.textContent = '购物车还是空的，去商品列表挑选一件吧。';
      container.append(empty);
    } else {
      for (const item of items) {
        const row = document.createElement('div');
        row.className = 'cart-row';
        const name = document.createElement('span');
        name.textContent = String(item.name ?? '');
        const amount = document.createElement('span');
        amount.textContent = `¥${item.price} × ${item.qty}`;
        row.append(name, amount);
        container.append(row);
      }
    }
  }
  renderCartCount();
}

document.addEventListener('DOMContentLoaded', () => {
  renderCartCount();

  document.querySelectorAll('[data-add]').forEach((button) => {
    button.addEventListener('click', () => {
      addToCart(button.dataset.add, button.dataset.name, Number(button.dataset.price));
      button.textContent = '已加入';
    });
  });

  const helpButton = document.querySelector('#btn-help');
  const helpPanel = document.querySelector('#help-panel');
  if (helpButton && helpPanel) {
    helpButton.addEventListener('click', () => { helpPanel.hidden = false; });
    const close = document.querySelector('#btn-help-close');
    if (close) close.addEventListener('click', () => { helpPanel.hidden = true; });
  }

  const clearButton = document.querySelector('#btn-clear');
  if (clearButton) {
    clearButton.addEventListener('click', () => {
      localStorage.removeItem(CART_KEY);
      renderCartPage();
    });
  }

  if (document.querySelector('#cart-items')) renderCartPage();

  const addButton = document.querySelector('#btn-add-cart');
  if (addButton) {
    const catalog = {
      cup: { name: '青瓷茶杯', price: 100 },
      tray: { name: '竹编托盘', price: 80 },
    };
    const id = new URLSearchParams(location.search).get('id') || 'cup';
    const product = catalog[id] || catalog.cup;
    addButton.dataset.id = id;
    addButton.dataset.name = product.name;
    addButton.dataset.price = String(product.price);
    addButton.addEventListener('click', () => {
      addToCart(addButton.dataset.id, addButton.dataset.name, Number(addButton.dataset.price));
      addButton.textContent = '已加入购物车';
    });
  }

  const productName = document.querySelector('#product-name');
  if (productName) {
    const catalog = {
      cup: { name: '青瓷茶杯', price: 100, desc: '手工拉坯，釉色温润，适合日常饮茶。' },
      tray: { name: '竹编托盘', price: 80, desc: '天然竹材编织，轻巧耐用，可用于茶席与收纳。' },
    };
    const id = new URLSearchParams(location.search).get('id') || 'cup';
    const product = catalog[id] || catalog.cup;
    productName.textContent = product.name;
    document.querySelector('#product-price').textContent = `¥${product.price}`;
    document.querySelector('#product-desc').textContent = product.desc;
  }

  const submit = document.querySelector('#btn-submit');
  if (submit) {
    submit.addEventListener('click', () => {
      const name = document.querySelector('#input-name').value.trim();
      const phone = document.querySelector('#input-phone').value.trim();
      const error = document.querySelector('#form-error');
      if (!name || !phone) {
        console.error('结算失败：请填写收件人和电话');
        error.textContent = '请填写收件人和电话后再提交。';
        return;
      }
      error.textContent = '';
      document.querySelector('#checkout-form').hidden = true;
      document.querySelector('#checkout-done').hidden = false;
    });
  }

  if (new URLSearchParams(location.search).get('bug') === 'overflow') {
    const strip = document.querySelector('#overflow-strip');
    if (strip) strip.hidden = false;
  }

  const couponButton = document.querySelector('#btn-coupon');
  const couponCount = document.querySelector('#coupon-count');
  if (couponButton && couponCount) {
    let claims = 0;
    couponButton.addEventListener('click', () => {
      // 领券请求模拟 180ms 延迟；缺少进行中锁，快速双击会重复计数
      setTimeout(() => {
        claims += 1;
        couponCount.textContent = String(claims);
      }, 180);
    });
  }
});
