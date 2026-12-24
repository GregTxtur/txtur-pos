const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {servePosQuotes} = require('./pos-quotes.cjs');

test('latest saved cart is selected by exact authorized Sales ID, including a lost project', async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'txtur-quote-resume-'));
  const previousCentral = process.env.TXTUR_CENTRAL_STAFF_ENABLED;
  delete process.env.TXTUR_CENTRAL_STAFF_ENABLED;
  try {
    const config = path.join(folder, 'site', 'configurator');
    fs.mkdirSync(config, {recursive:true});
    const login = await servePosQuotes(config, {posLookup:'quoteStaffAdd', firstName:'Test', lastName:'Associate',
      email:'staff@example.invalid', pin:'1234', showroom:'richmond'});
    const store = path.join(folder, 'pos-quotes');
    const entries = [
      [1,'SALE-target','2025-01-01T00:00:00Z',1],
      [2,'SALE-target','2025-05-01T00:00:00Z',3],
      [3,'SALE-unrelated','2026-06-01T00:00:00Z',9],
    ];
    for (const [index, id, updatedAt, revision] of entries) {
      const number = `QT-00000000-0000-4000-8000-00000000000${index}`;
      fs.writeFileSync(path.join(store, number+'.json'), JSON.stringify({number, updatedAt, revision,
        cart:{salesOpportunityId:id, lines:[]}}));
    }
    const bridge = async (_staff, request) => {
      assert.equal(request.action, 'get');
      if (request.id==='SALE-denied') throw Error('Unavailable project');
      return {opportunity:{id:request.id, archivedStatus:'Lost'}};
    };
    const latest = id => servePosQuotes(config,{posLookup:'quoteLatestForProject',session:login.session,salesOpportunityId:id},null,null,null,bridge);
    assert.equal((await latest('SALE-target')).quote.revision,3);
    assert.equal((await latest('SALE-no-cart')).quote,null);
    await assert.rejects(latest('SALE-denied'),/Unavailable project/);
  } finally {
    if(previousCentral===undefined)delete process.env.TXTUR_CENTRAL_STAFF_ENABLED;
    else process.env.TXTUR_CENTRAL_STAFF_ENABLED=previousCentral;
    fs.rmSync(folder,{recursive:true,force:true});
  }
});
