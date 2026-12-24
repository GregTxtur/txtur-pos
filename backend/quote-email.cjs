const {saleTotals} = require('./cart.js');
const money = new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
const escape = value => String(value ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

function assetUrl(source, origin) {
  if (!source || typeof source !== 'string') return '';
  try {
    const url = new URL(source,origin);
    return url.origin === origin && /^\/(img|configurator)\//.test(url.pathname) ? url.href : '';
  } catch { return ''; }
}

function quoteEmail(record, link, origin) {
  const cart = record.cart;
  const review = new URL('/configurator/quote-review.html',origin);
  review.hash = new URLSearchParams({quote:link}).toString();
  const payable = record.tax !== null && (cart.fulfillment === 'pickup' || Number.isFinite(cart.deliveryFee));
  const payment = new URL(review);
  payment.hash = new URLSearchParams({quote:link,pay:'1'}).toString();
  const pricing = saleTotals(cart.lines,cart.discounts,cart.fulfillment === 'delivery' ? cart.deliveryFee : null);
  const lines = cart.lines.map((line,index)=>{
    const photo = assetUrl(line.photo,origin);
    const details = (line.details || []).filter(([label])=>!['Item note','Material source','Factory SKU','Material TU'].includes(label));
    const specs = details.map(([label,value])=>'<tr><td style="padding:5px 0;border-top:1px solid #e0e6df;font-weight:600;color:#53615b">'+escape(label)+'</td><td align="right" style="padding:5px 0;border-top:1px solid #e0e6df">'+escape(value)+'</td></tr>').join('');
    const thumbs = (line.thumbnails || []).map(thumb=>{
      const src = assetUrl(thumb.src,origin);
      return src ? '<span style="display:inline-block;margin:8px 10px 0 0"><img src="'+escape(src)+'" alt="" width="36" height="36" style="vertical-align:middle;border-radius:4px;object-fit:cover"> '+escape(thumb.label)+'</span>' : '';
    }).join('');
    return '<table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #d3ddd4;border-radius:6px;margin:0 0 16px"><tr><td style="padding:12px 15px;background:#e5ede4;font-weight:650">'+escape(line.title)+' · Qty '+escape(line.quantity ?? 1)+'</td><td align="right" style="padding:12px 15px;background:#e5ede4;font-weight:650;white-space:nowrap">'+money.format(pricing.lineNets[index]/100)+'</td></tr><tr><td colspan="2" style="padding:15px">'+
      (photo ? '<img src="'+escape(photo)+'" width="140" alt="Reference image" style="float:left;max-width:34%;height:auto;margin:0 15px 10px 0">' : '')+
      '<table width="'+(photo?'64%':'100%')+'" cellpadding="0" cellspacing="0" style="font-size:13px">'+specs+'</table><div style="clear:both;font-size:12px;color:#53615b">'+thumbs+(line.customDrawing?'<p>View the configured drawing in your online quote.</p>':'')+'</div></td></tr></table>';
  }).join('');
  const delivery = cart.fulfillment === 'pickup' ? 0 : Number.isFinite(cart.deliveryFee) ? pricing.deliveryNet/100 : null;
  const rows = [['Merchandise',money.format(pricing.gross/100)],
    ...(pricing.merchandiseDiscount?[['Merchandise adjustments','−'+money.format(pricing.merchandiseDiscount/100)]]:[]),
    ['Delivery & installation',delivery===null?'Pending':money.format(delivery)],
    ...(pricing.deliveryDiscount?[['Delivery adjustment','−'+money.format(pricing.deliveryDiscount/100)]]:[]),
    ['Tax',record.tax===null?'Pending':money.format(record.tax)],
    ['Quote total',payable?money.format(record.subtotal+delivery+record.tax):'Pending']];
  const totals = rows.map(([label,value],i)=>'<tr'+(i===rows.length-1?' style="font-weight:bold"':'')+'><td style="padding:6px 14px">'+escape(label)+'</td><td align="right" style="padding:6px 14px">'+escape(value)+'</td></tr>').join('');
  const address = cart.fulfillment === 'pickup' ? 'Roanoke warehouse pickup' : ['Delivery & installation',cart.address?.street,cart.address?.city,cart.address?.state,cart.address?.zip].filter(Boolean).join(' · ');
  return {subject:'Your TXTUR furniture quote',body:'<html><body><div style="font:15px/1.5 Arial,sans-serif;color:#19241f;max-width:680px;margin:auto;padding:24px"><p style="font-size:26px;letter-spacing:4px;font-weight:bold;color:#2f493d;margin:0 0 12px">TXTUR</p><h1 style="font-size:27px;margin:0">Your furniture quote</h1><p>Thank you for considering TXTUR. Below is your personalized furniture quote, including your selections and pricing.</p><p style="padding:12px 0;border-block:1px solid #d4dfd9"><strong>Prepared for:</strong> '+escape(cart.customer.name || cart.customer.email)+'<br><strong>Fulfillment:</strong> '+escape(address)+'</p>'+lines+'<table width="100%" style="background:#edf3ee;border-radius:6px;margin:20px 0">'+totals+'</table><div style="text-align:center;border-top:1px solid #d4dfd9;padding-top:22px">'+(payable?'<h2 style="font-size:20px">Ready to make it yours?</h2><p>Continue to secure Shopify checkout when you’re ready to place your order.</p><p><a href="'+escape(payment.href)+'" style="display:inline-block;padding:14px 25px;background:#2f493d;color:#fff;font-weight:bold;text-decoration:none;border-radius:6px">Proceed to Payment</a></p>':'<p>We’ll confirm delivery and tax before payment is available.</p>')+'<p><a href="'+escape(review.href)+'" style="color:#365a48">View your complete quote</a></p><p>Have questions or want to make changes? Reply to this email and we’ll be happy to help.</p><p style="font-size:12px;color:#53615b">TXTUR · Made to order in Roanoke, Virginia</p></div></div></body></html>'};
}
module.exports = {quoteEmail};
