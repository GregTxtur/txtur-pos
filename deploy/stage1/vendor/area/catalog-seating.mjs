import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';

const require=createRequire(import.meta.url);
const {quote}=require(resolve(process.argv[2]));
const {matrix,requests}=JSON.parse(readFileSync(0,'utf8'));

function seatOptions({id,layout,orientation,extension}) {
  const product=matrix.products[id];
  const options=[];
  const extensions=product.chaiseExtensions||[extension];
  for(const deepSeat of [false,true])for(const chaiseExtension of extensions) {
    const selections={depth:deepSeat?'deep':'standard',
      ...(layout&&{layout}),...(orientation&&{orientation}),
      ...(chaiseExtension!=null&&{chaiseExtension})};
    const priced=quote(product,matrix,selections);
    const dimensions=deepSeat?priced.variant?.deepDimensions:priced.variant?.dimensions;
    if(!Number.isFinite(priced.amount)||!dimensions?.width||!dimensions?.depth||
        product.skuHold||priced.factoryPending&&!product.allowManualFactoryIdentification)continue;
    options.push({deepSeat,startingPrice:priced.amount,width:dimensions.width,depth:dimensions.depth,
      seatDepth:dimensions.seatDepth,chaiseExtension:chaiseExtension??null});
  }
  return options;
}
process.stdout.write(JSON.stringify(requests.map(seatOptions)));
