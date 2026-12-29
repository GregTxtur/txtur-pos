const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {servePosQuotes} = require('./pos-quotes.cjs');

test('branded quote sends the saved pricing and signed payment link through Thread without starting Shopify payment', async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(),'txtur-quote-email-'));
  const previousOrigin = process.env.TXTUR_POS_ORIGIN;
  const previousCentral = process.env.TXTUR_CENTRAL_STAFF_ENABLED;
  process.env.TXTUR_POS_ORIGIN = 'https://spec.example.invalid';
  delete process.env.TXTUR_CENTRAL_STAFF_ENABLED;
  try {
    const config = path.join(folder,'site','configurator');
    fs.mkdirSync(config,{recursive:true});
    const login = await servePosQuotes(config,{posLookup:'quoteStaffAdd',firstName:'Test',lastName:'Associate',email:'staff@example.invalid',pin:'1234',showroom:'roanoke'});
    const number = 'QT-00000000-0000-4000-8000-000000000001';
    fs.writeFileSync(path.join(folder,'pos-quotes',number+'.json'),JSON.stringify({
      number,revision:1,subtotal:1495,tax:79.24,cart:{salesOpportunityId:'SALE-fictional',sellingLocation:'roanoke',fulfillment:'pickup',
        customer:{email:'customer@example.invalid',name:'Customer & Co'},lines:[{title:'Maki Chair',amount:1495,quantity:1,photo:'/img/chair.webp',details:[['Wood species','White Oak'],['Item note','Private note'],['Fabric','Badlands · Hemp']]}]}
    }));
    const {link} = await servePosQuotes(config,{posLookup:'quoteShare',session:login.session,id:number});
    const bridge = async (person,request) => {
      assert.equal(person.email,'staff@example.invalid');
      assert.equal(request.action,'quoteMailQueue');
      assert.equal(request.recipient,'customer@example.invalid');
      assert.equal(request.revision,1);
      assert.match(request.body,/Customer &amp; Co/);
      assert.match(request.body,/\$1,574\.24/);
      assert.match(request.body,/Proceed to Payment/);
      assert.match(request.body,/pay=1/);
      assert.match(request.body,/https:\/\/spec\.example\.invalid\/img\/chair\.webp/);
      assert.doesNotMatch(request.body,/Private note/);
      return {status:'Queued',recipient:request.recipient};
    };
    const noPayment = () => assert.fail('Quote email must not start payment');
    const result = await servePosQuotes(config,{posLookup:'quoteSendEmail',session:login.session,link},null,noPayment,noPayment,bridge);
    assert.equal(result.status,'Queued');
    await assert.rejects(servePosQuotes(config,{posLookup:'quoteSendEmail',session:'',link},null,noPayment,noPayment,bridge),/Sign in/);
    await assert.rejects(servePosQuotes(config,{posLookup:'quoteSendEmail',session:login.session,link:link+'x'},null,noPayment,noPayment,bridge),/invalid/);
    // A superseded quote cannot open a checkout or send another email.
    const filename = path.join(folder,'pos-quotes',number+'.json');
    const saved = JSON.parse(fs.readFileSync(filename,'utf8'));
    fs.writeFileSync(filename,JSON.stringify({...saved,revision:2}));
    await assert.rejects(servePosQuotes(config,{posLookup:'quotePay',link},null,noPayment,noPayment,bridge),/quote was revised/);
    await assert.rejects(servePosQuotes(config,{posLookup:'quoteSendEmail',session:login.session,link},null,noPayment,noPayment,bridge),/latest quote/);
  } finally {
    if(previousCentral===undefined)delete process.env.TXTUR_CENTRAL_STAFF_ENABLED; else process.env.TXTUR_CENTRAL_STAFF_ENABLED=previousCentral;
    if(previousOrigin===undefined)delete process.env.TXTUR_POS_ORIGIN; else process.env.TXTUR_POS_ORIGIN=previousOrigin;
    fs.rmSync(folder,{recursive:true,force:true});
  }
});
