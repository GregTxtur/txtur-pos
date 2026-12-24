const parameters = new URLSearchParams(location.hash.slice(1));
const link = parameters.get('quote');
const money = new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
const find = selector => document.querySelector(selector);
function element(tag,text) {
  const el = document.createElement(tag);
  if (text !== undefined) el.textContent = text;
  return el;
}
async function requestQuote(posLookup) {
  const response = await fetch('/api/checkout',{
    method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({posLookup,link}),
  });
  const result = await response.json();
  if (!response.ok) throw Error(result.error || 'TXTUR could not load your quote.');
  return result;
}

async function loadQuote() {
  if (!link) throw Error('Open the review link supplied by TXTUR.');
  const {quote} = await requestQuote('quoteReview');
  find('[data-reference]').textContent = quote.number.slice(0,11);
  const deliveryAddress = quote.address && [quote.address.street,quote.address.city,quote.address.state,quote.address.zip].filter(Boolean).join(', ');
  for (const [label,value] of [
    ['Prepared for',quote.customer],['Fulfillment',quote.fulfillment === 'pickup' ? 'Roanoke warehouse pickup' : deliveryAddress || 'Delivery & installation'],
    ['Selling showroom',quote.sellingLocation === 'richmond' ? 'Richmond Showroom' : 'Roanoke Showroom'],
  ]) {
    const block = element('div');
    block.append(element('strong',label),element('p',value));
    find('[data-info]').append(block);
  }
  for (const line of quote.lines) {
    find('[data-items]').append(window.TXTURQuoteLine(line,money.format(line.total ?? line.amount * (line.quantity ?? 1))));
  }
  const delivery = quote.fulfillment === 'pickup' ? 0 : quote.deliveryFee;
  const taxLabel = quote.outOfState ? 'Out-of-state delivery tax' : 'Virginia tax' + (quote.tax === null ? '' : quote.sellingLocation === 'richmond' ? ' (6%)' : ' (5.3%)');
  for (const [label,value] of [
    ['Merchandise',money.format(quote.gross ?? quote.subtotal)],
    ...(quote.merchandiseDiscount ? [['Merchandise discounts','−' + money.format(quote.merchandiseDiscount)]] : []),
    ['Delivery & installation',Number.isFinite(delivery) ? money.format(delivery) : 'Pending'],
    ...(quote.deliveryDiscount ? [['Delivery discount applied',money.format(quote.deliveryDiscount)]] : []),
    [taxLabel,quote.tax === null ? 'Pending confirmation' : money.format(quote.tax)],
    ['Quote total',quote.canPay ? money.format(quote.subtotal+delivery+(quote.tax ?? 0)) : 'Pending'],
  ]) {
    const row = element('div');
    row.append(element('dt',label),element('dd',value));
    find('[data-totals]').append(row);
  }
  find('[data-quote]').hidden = false;
  find('[data-status]').hidden = true;
  const print = find('[data-print]');
  print.hidden = false;
  print.addEventListener('click',()=>window.print());
  const pay = find('[data-pay]');
  if (parameters.get('view') === '1') {
    find('.staff-quote-pay').hidden = true;
    document.querySelector('h1').textContent = 'Order configuration';
    return;
  }
  pay.disabled = !quote.canPay;
  if (!quote.canPay) find('[data-pay-help]').textContent = 'TXTUR is confirming delivery and tax. Payment is available once the quote is finalized.';
  async function proceedToPayment() {
    pay.disabled = true;
    find('[data-pay-status]').textContent = 'Opening Shopify payment…';
    try {
      const {url} = await requestQuote('quotePay');
      location.assign(url);
    } catch (error) {
      find('[data-pay-status]').textContent = error.message;
      pay.disabled = false;
    }
  }
  pay.addEventListener('click',proceedToPayment);
  if (parameters.get('pay') === '1' && quote.canPay) await proceedToPayment();
}
loadQuote().catch(error=>{find('[data-status]').textContent = error.message;});
