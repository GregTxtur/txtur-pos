export const thickness = 1.5;
export const minimumGap = .25;

export function evenConsoleShelves(height, count) {
  const gap=(height-thickness*(count+1))/(count+1);
  return Array.from({length:count},(_,i)=>Math.round(((gap+thickness)*(i+1)-thickness)*2)/2);
}

export function consoleQuote(prices, options) {
  const {width,depth,height,shelves,finish='clear'}=options || {};
  const between=(value,min,max)=>Number.isFinite(value)&&value>=min&&value<=max;
  if(!between(width,24,96)||!between(depth,10,25)||!between(height,16,48)||
     !['clear','white'].includes(finish)||!Array.isArray(shelves)||shelves.length>4) throw Error('Enter valid console dimensions and up to four shelves.');
  const gaps=shelves.map((bottom,i)=>bottom-(i?shelves[i-1]+thickness:0));
  gaps.push(height-thickness-(shelves.length?shelves.at(-1)+thickness:0));
  if(gaps.some(gap=>!Number.isFinite(gap)||gap<minimumGap-1e-6)) throw Error('Keep at least ¼″ of clearance between boards.');
  const stockWidth=Math.max(3,Math.ceil(width/12));
  const board=depth<=12.5?'half':'full';
  const ladder=prices[stockWidth]?.[board];
  if(!ladder)throw Error('No imported price for this board size.');
  const shelfRate=ladder[1]-ladder[0];
  const heightBand=height<=24?-1:height<=36?0:1;
  const uprightAllowance=(prices[3][board][1]-prices[3][board][0])/3;
  const standard=Math.round((ladder[shelves.length]??ladder[3]+shelfRate)*100+heightBand*uprightAllowance*100)/100;
  const amount=prices.priceAdjustmentRate ? Math.round(standard*(1+prices.priceAdjustmentRate)*100)/100 : standard;
  const inches=n=>`${Number(n.toFixed(2))}″`;
  const details=[
    ['Overall dimensions',`${inches(width)} W × ${inches(depth)} D × ${inches(height)} H`],
    ['Material','German Beech LVL'],
    ['Finish',finish==='white'?'Osmo White':'Osmo Clear'],
    ['Board allocation',`${stockWidth}′ · ${board==='half'?'Half Board':'Full Board'}`],
    ['Board thickness','1½″'],
    ['Shelves',String(shelves.length)],
    ...shelves.map((bottom,i)=>[`Shelf ${i+1} underside`,inches(bottom)+' above floor']),
    ['Clear openings',gaps.map(inches).join(' / ')+' · bottom to top'],
  ];
  return {title:'LVL Bridge Console',amount,details,gaps,stockWidth,board,heightBand,shelfRate};
}
