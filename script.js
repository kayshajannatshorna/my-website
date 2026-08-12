/* =====================================================================
   SMART LAND-TO-HOME — application logic
   Sections:
   1. State & persistence
   2. Settings / constants
   3. SVG drawing primitives + furniture symbol library
   4. Room design variant generators (10 per room type)
   5. Land + floor + room recommendation engine
   6. UI: navigation, dashboard, land form, room planner
   7. UI: design library, preview modal, compare
   8. UI: custom designer (drag & drop editor)
   9. UI: complete floor plan + room schedule
   10. Save / export
   11. AI assistant (rule based)
   12. Init
===================================================================== */

/* ------------------------- 1. STATE ------------------------- */

const DEFAULT_SETTINGS = {
  minRoomLen: 30, minRoomWid: 20,     // ft — configurable minimum room size rule
  wallThickness: 6,                    // inches
  doorWidth: 3, windowWidth: 4,        // ft
  setbackFront: 5, setbackRear: 5, setbackLeft: 3, setbackRight: 3,
  furnitureScale: 100,
  floorHeight: 10,
};

const state = {
  unit: 'ft',
  settings: loadJSON('sl2h_settings', { ...DEFAULT_SETTINGS }),
  land: null,             // {length,width,area,buildable,open,roadSide}
  requirements: null,
  floorPlanCalc: null,    // {recommendedFloors, reasoning}
  roomPlan: null,         // {floors:[{floorIndex,name,rooms:[{id,type,name,length,width,area}]}]}
  selectedDesigns: {},    // roomInstanceId -> {roomType, variantIndex}
  customRooms: {},        // roomType -> custom editor config (deep copy, user edited)
  compareSet: [],         // [{roomType,variantIndex}]
  currentLibraryRoom: 'living-room',
  activeFloorTab: 0,
  activePlanOption: 'A',
  savedProjects: loadJSON('sl2h_projects', []),
  chatLog: [],
};

function loadJSON(key, fallback){
  try{ const v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; }
  catch(e){ return fallback; }
}
function saveJSON(key, val){ try{ localStorage.setItem(key, JSON.stringify(val)); }catch(e){} }

/* ------------------------- 2. ROOM TYPE CATALOG ------------------------- */

const ROOM_TYPES = {
  'living-room':  { label:'Living Room',  icon:'sofa',   defaultLen:30, defaultWid:20, gen: livingRoomVariants },
  'bedroom':      { label:'Bedroom',      icon:'bed',    defaultLen:30, defaultWid:20, gen: bedroomVariants },
  'bathroom':     { label:'Bathroom',     icon:'bath',   defaultLen:30, defaultWid:20, gen: bathroomVariants },
  'dining-room':  { label:'Dining Room',  icon:'dining', defaultLen:30, defaultWid:20, gen: diningVariants },
  'kitchen':      { label:'Kitchen',      icon:'kitchen',defaultLen:30, defaultWid:20, gen: kitchenVariants },
  'drawing-room': { label:'Drawing Room', icon:'draw',   defaultLen:30, defaultWid:20, gen: drawingRoomVariants },
  'guest-room':   { label:'Guest Room',   icon:'bed',    defaultLen:30, defaultWid:20, gen: (l,w)=>genericVariants('guest-room','Guest Room',l,w,['bed','wardrobe','side-table']) },
  'study-room':   { label:'Study Room',   icon:'desk',   defaultLen:30, defaultWid:20, gen: (l,w)=>genericVariants('study-room','Study Room',l,w,['desk','chair','shelf']) },
  'family-room':  { label:'Family Room',  icon:'sofa',   defaultLen:30, defaultWid:20, gen: (l,w)=>genericVariants('family-room','Family Room',l,w,['sofa','tv','center-table']) },
  'prayer-room':  { label:'Prayer Room',  icon:'prayer', defaultLen:30, defaultWid:20, gen: (l,w)=>genericVariants('prayer-room','Prayer Room',l,w,['prayer-mat','shelf']) },
  'balcony':      { label:'Balcony',      icon:'balcony',defaultLen:30, defaultWid:20, gen: (l,w)=>genericVariants('balcony','Balcony',l,w,['chair','side-table']) },
  'laundry-room': { label:'Laundry Room', icon:'laundry',defaultLen:30, defaultWid:20, gen: (l,w)=>genericVariants('laundry-room','Laundry Room',l,w,['washing-machine','shelf']) },
  'store-room':   { label:'Store Room',   icon:'store',  defaultLen:30, defaultWid:20, gen: (l,w)=>genericVariants('store-room','Store Room',l,w,['shelf','shelf']) },
  'garage':       { label:'Garage / Parking', icon:'car', defaultLen:30, defaultWid:20, gen: (l,w)=>genericVariants('garage','Garage / Parking',l,w,['car']) },
  'staircase':    { label:'Staircase',    icon:'stairs', defaultLen:30, defaultWid:20, gen: (l,w)=>genericVariants('staircase','Staircase',l,w,['stairs']) },
};

const STYLE_NAMES_MAJOR = ['Modern','Minimal','Luxury','Family Style','Open Plan','Window Focused','Feature-Wall Focused','Furniture Optimized','Spacious Layout','Premium Contemporary'];
const STYLE_NAMES_GENERIC = ['Compact','Modern','Minimal','Functional','Premium','Space-Saving','Classic','Contemporary','Efficient','Deluxe'];

/* ------------------------- 3. SVG PRIMITIVES ------------------------- */

const SVG_NS = 'http://www.w3.org/2000/svg';
const CANVAS_W = 420, CANVAS_H = 320;         // px viewBox
const MARGIN = 46;                             // px margin for dimension lines

// fit a room of lengthFt x widthFt into the drawable box, return scale + origin
function fitRoom(lengthFt, widthFt){
  const maxW = CANVAS_W - MARGIN*2, maxH = CANVAS_H - MARGIN*2 - 18;
  const scale = Math.min(maxW/lengthFt, maxH/widthFt);
  const pxW = lengthFt*scale, pxH = widthFt*scale;
  const x0 = MARGIN + (maxW-pxW)/2;
  const y0 = MARGIN + (maxH-pxH)/2;
  return {scale, x0, y0, pxW, pxH};
}

function esc(s){ return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;'); }

function svgWall(x0,y0,pxW,pxH){
  return `<rect x="${x0}" y="${y0}" width="${pxW}" height="${pxH}" fill="#FBFCFE" stroke="#0B1B33" stroke-width="3"/>`;
}

function svgGrid(x0,y0,pxW,pxH){
  let s='';
  const step=20;
  for(let x=x0; x<=x0+pxW; x+=step) s+=`<line x1="${x}" y1="${y0}" x2="${x}" y2="${y0+pxH}" stroke="#EEF1F6" stroke-width="1"/>`;
  for(let y=y0; y<=y0+pxH; y+=step) s+=`<line x1="${x0}" y1="${y}" x2="${x0+pxW}" y2="${y}" stroke="#EEF1F6" stroke-width="1"/>`;
  return `<g>${s}</g>`;
}

function svgDimensions(x0,y0,pxW,pxH,lengthFt,widthFt){
  const off=16;
  return `
  <g stroke="#2555D9" stroke-width="1" font-family="JetBrains Mono, monospace" fill="#2555D9">
    <line x1="${x0}" y1="${y0-off}" x2="${x0+pxW}" y2="${y0-off}" marker-start="url(#tick)" marker-end="url(#tick)"/>
    <text x="${x0+pxW/2}" y="${y0-off-6}" font-size="10" text-anchor="middle">${lengthFt} ft</text>
    <line x1="${x0-off}" y1="${y0}" x2="${x0-off}" y2="${y0+pxH}" marker-start="url(#tick)" marker-end="url(#tick)"/>
    <text x="${x0-off-6}" y="${y0+pxH/2}" font-size="10" text-anchor="middle" transform="rotate(-90 ${x0-off-6} ${y0+pxH/2})">${widthFt} ft</text>
  </g>`;
}

function svgDefs(){
  return `<defs>
    <marker id="tick" markerWidth="8" markerHeight="8" refX="4" refY="4" orient="auto">
      <line x1="4" y1="0" x2="4" y2="8" stroke="#2555D9" stroke-width="1.4"/>
    </marker>
  </defs>`;
}

// door: placed on a wall side ('top','bottom','left','right') at fraction pos (0-1), width in ft
function svgDoor(x0,y0,pxW,pxH,scale,side,pos,widthFt,swing='in', kind='single'){
  const wFt = widthFt;
  const wPx = wFt*scale;
  let hx,hy, ang;
  if(side==='top'){ hx = x0+pxW*pos; hy=y0; ang=0; }
  else if(side==='bottom'){ hx = x0+pxW*pos; hy=y0+pxH; ang=180; }
  else if(side==='left'){ hx = x0; hy=y0+pxH*pos; ang=270; }
  else { hx = x0+pxW; hy=y0+pxH*pos; ang=90; }

  const gapStart = -wPx/2, gapEnd = wPx/2;
  let s = `<g transform="translate(${hx} ${hy}) rotate(${ang})">`;
  // erase wall segment (white line thicker than wall stroke)
  s += `<line x1="${gapStart}" y1="0" x2="${gapEnd}" y2="0" stroke="#FBFCFE" stroke-width="6"/>`;
  if(kind==='sliding'){
    s += `<line x1="${gapStart}" y1="-2" x2="${gapEnd}" y2="-2" stroke="#33455F" stroke-width="2"/>`;
    s += `<line x1="${gapStart}" y1="2" x2="${gapEnd-wPx*0.45}" y2="2" stroke="#33455F" stroke-width="2"/>`;
  } else if(kind==='double'){
    const half=wPx/2;
    s += `<line x1="${gapStart}" y1="0" x2="${gapStart}" y2="${half}" stroke="#33455F" stroke-width="1.6"/>`;
    s += `<path d="M ${gapStart} 0 A ${half} ${half} 0 0 1 ${gapStart+half} ${half}" fill="none" stroke="#33455F" stroke-width="1" stroke-dasharray="2,2"/>`;
    s += `<line x1="0" y1="0" x2="0" y2="${half}" stroke="#33455F" stroke-width="1.6"/>`;
    s += `<path d="M 0 0 A ${half} ${half} 0 0 0 ${-half} ${half}" fill="none" stroke="#33455F" stroke-width="1" stroke-dasharray="2,2"/>`;
  } else {
    s += `<line x1="${gapStart}" y1="0" x2="${gapStart}" y2="${wPx}" stroke="#33455F" stroke-width="1.8"/>`;
    s += `<path d="M ${gapStart} 0 A ${wPx} ${wPx} 0 0 1 ${gapStart+wPx} ${wPx}" fill="none" stroke="#33455F" stroke-width="1" stroke-dasharray="2,2"/>`;
  }
  s += `</g>`;
  return s;
}

function svgWindow(x0,y0,pxW,pxH,scale,side,pos,widthFt,kind='small'){
  const wPx = widthFt*scale;
  let x1,y1,x2,y2;
  if(side==='top'){ x1=x0+pxW*pos-wPx/2; y1=y0; x2=x0+pxW*pos+wPx/2; y2=y0; }
  else if(side==='bottom'){ x1=x0+pxW*pos-wPx/2; y1=y0+pxH; x2=x0+pxW*pos+wPx/2; y2=y0+pxH; }
  else if(side==='left'){ x1=x0; y1=y0+pxH*pos-wPx/2; x2=x0; y2=y0+pxH*pos+wPx/2; }
  else { x1=x0+pxW; y1=y0+pxH*pos-wPx/2; x2=x0+pxW; y2=y0+pxH*pos+wPx/2; }
  const stroke = kind==='ventilation' ? '#8FA1C7' : '#2555D9';
  return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${stroke}" stroke-width="5"/>
          <line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#FBFCFE" stroke-width="1.4"/>`;
}

// generic labeled rect furniture, position/size in ft relative to room origin, rotation degrees
function fx(x0,y0,scale,ftx,fty,ftw,fth,rot,fill,label,rx=3){
  const px = x0+ftx*scale, py=y0+fty*scale, pw=ftw*scale, ph=fth*scale;
  const cx = px+pw/2, cy=py+ph/2;
  return `<g transform="rotate(${rot} ${cx} ${cy})">
    <rect x="${px}" y="${py}" width="${pw}" height="${ph}" rx="${rx}" fill="${fill}" stroke="#33455F" stroke-width="1"/>
    ${label?`<text x="${cx}" y="${cy+3}" font-size="8.4" font-family="Inter, sans-serif" fill="#0B1B33" text-anchor="middle">${esc(label)}</text>`:''}
  </g>`;
}

const FURN_COLOR = {
  bed:'#DCE7FD', wardrobe:'#EAD9C4', 'side-table':'#F1E4C9', sofa:'#D6E4FF', 'center-table':'#E9DFC8',
  tv:'#C9D3E0', 'dining-table':'#F0E3C7', chair:'#E4ECFB', counter:'#D8E9DD', fridge:'#CFE3F5',
  sink:'#CFE3F5', island:'#E3EFE6', toilet:'#E9F1FB', basin:'#E9F1FB', shower:'#DDEEF7', bathtub:'#DDEEF7',
  desk:'#F1E4C9', shelf:'#EAD9C4', 'prayer-mat':'#F3E3D0', car:'#DDE3EC', stairs:'#E7EAF0', 'washing-machine':'#D6E7F0'
};

function drawFurniture(x0,y0,scale,item){
  const {type,x,y,w,h,rot=0} = item;
  const fill = FURN_COLOR[type] || '#E8ECF3';
  switch(type){
    case 'bed': return fx(x0,y0,scale,x,y,w,h,rot,fill,'Bed');
    case 'wardrobe': return fx(x0,y0,scale,x,y,w,h,rot,fill,'Wardrobe');
    case 'side-table': return fx(x0,y0,scale,x,y,w,h,rot,fill,'');
    case 'sofa': return fx(x0,y0,scale,x,y,w,h,rot,fill,'Sofa');
    case 'center-table': return fx(x0,y0,scale,x,y,w,h,rot,fill,'Table');
    case 'tv': return fx(x0,y0,scale,x,y,w,h,rot,'#8291A8','TV',2);
    case 'dining-table': return fx(x0,y0,scale,x,y,w,h,rot,fill,'Dining Table');
    case 'chair': return fx(x0,y0,scale,x,y,w,h,rot,fill,'',6);
    case 'counter': return fx(x0,y0,scale,x,y,w,h,rot,fill,'Counter');
    case 'fridge': return fx(x0,y0,scale,x,y,w,h,rot,fill,'Fridge');
    case 'sink': return fx(x0,y0,scale,x,y,w,h,rot,fill,'Sink');
    case 'island': return fx(x0,y0,scale,x,y,w,h,rot,fill,'Island');
    case 'toilet': return fx(x0,y0,scale,x,y,w,h,rot,fill,'WC',8);
    case 'basin': return fx(x0,y0,scale,x,y,w,h,rot,fill,'Basin',8);
    case 'shower': return fx(x0,y0,scale,x,y,w,h,rot,fill,'Shower');
    case 'bathtub': return fx(x0,y0,scale,x,y,w,h,rot,fill,'Bathtub',10);
    case 'desk': return fx(x0,y0,scale,x,y,w,h,rot,fill,'Desk');
    case 'shelf': return fx(x0,y0,scale,x,y,w,h,rot,fill,'Shelf');
    case 'prayer-mat': return fx(x0,y0,scale,x,y,w,h,rot,fill,'Mat');
    case 'car': return fx(x0,y0,scale,x,y,w,h,rot,fill,'Car');
    case 'stairs': return drawStairs(x0,y0,scale,item);
    case 'washing-machine': return fx(x0,y0,scale,x,y,w,h,rot,fill,'W/M',6);
    default: return fx(x0,y0,scale,x,y,w,h,rot,fill,type);
  }
}

function drawStairs(x0,y0,scale,item){
  const {x,y,w,h,rot=0} = item;
  const px=x0+x*scale, py=y0+y*scale, pw=w*scale, ph=h*scale;
  const cx=px+pw/2, cy=py+ph/2;
  const steps=7; let lines='';
  for(let i=0;i<=steps;i++){
    const yy = py + (ph/steps)*i;
    lines += `<line x1="${px}" y1="${yy}" x2="${px+pw}" y2="${yy}" stroke="#33455F" stroke-width="1"/>`;
  }
  return `<g transform="rotate(${rot} ${cx} ${cy})">
    <rect x="${px}" y="${py}" width="${pw}" height="${ph}" fill="${FURN_COLOR.stairs}" stroke="#33455F" stroke-width="1"/>
    ${lines}
    <text x="${cx}" y="${cy+3}" font-size="8" text-anchor="middle" fill="#0B1B33">UP</text>
  </g>`;
}

// full room SVG string
function buildRoomSVG(config){
  const {lengthFt, widthFt, doors=[], windows=[], furniture=[], name, style, area} = config;
  const {scale,x0,y0,pxW,pxH} = fitRoom(lengthFt, widthFt);
  let s = `<svg viewBox="0 0 ${CANVAS_W} ${CANVAS_H}" xmlns="${SVG_NS}">`;
  s += svgDefs();
  s += `<rect x="0" y="0" width="${CANVAS_W}" height="${CANVAS_H}" fill="#ffffff"/>`;
  s += svgGrid(x0,y0,pxW,pxH);
  s += svgWall(x0,y0,pxW,pxH);
  furniture.forEach(item=> s += drawFurniture(x0,y0,scale,item));
  doors.forEach(d=> s += svgDoor(x0,y0,pxW,pxH,scale,d.side,d.pos,d.width||3,'in',d.kind||'single'));
  windows.forEach(w=> s += svgWindow(x0,y0,pxW,pxH,scale,w.side,w.pos,w.width||4,w.kind||'small'));
  s += svgDimensions(x0,y0,pxW,pxH,lengthFt,widthFt);
  s += `<text x="${CANVAS_W/2}" y="${CANVAS_H-10}" font-family="Space Grotesk, sans-serif" font-size="11" font-weight="600" fill="#0B1B33" text-anchor="middle">${esc(name||'')}${style?` — ${esc(style)}`:''}</text>`;
  s += `</svg>`;
  return s;
}

/* ------------------------- 4. ROOM VARIANT GENERATORS ------------------------- */
/* Each generator returns an array of 10 config objects:
   {id, roomType, variantIndex, name, style, lengthFt, widthFt, area, doors, windows, furniture} */

function baseConfig(roomType, roomLabel, idx, style, l, w){
  return { id:`${roomType}-${idx}`, roomType, variantIndex:idx, name:roomLabel, style, lengthFt:l, widthFt:w, area:+(l*w).toFixed(0), doors:[], windows:[], furniture:[] };
}

// deterministic pseudo-random per index so layouts are stable but varied
function seeded(i, salt){ return ((Math.sin(i*12.9898+salt*78.233)*43758.5453)%1+1)%1; }

function livingRoomVariants(l=30,w=20){
  const out=[];
  for(let i=0;i<10;i++){
    const style = STYLE_NAMES_MAJOR[i];
    const c = baseConfig('living-room','Living Room',i,style,l,w);
    const sofaOnBottom = i%2===0;
    const tvSide = i%3===0 ? 'top':'left';
    c.doors.push({side:'bottom', pos:0.15, kind: i%4===0?'double':'single', width: i%4===0?5:3});
    c.windows.push({side:'top', pos:0.6, width: style==='Window Focused'?10:5, kind: style==='Window Focused'?'large':'small'});
    if(style==='Window Focused') c.windows.push({side:'top', pos:0.85, width:5});
    // TV wall
    if(tvSide==='top') c.furniture.push({type:'tv', x:l*0.35, y:0.6, w:l*0.3, h:0.6, rot:0});
    else c.furniture.push({type:'tv', x:0.6, y:w*0.35, w:0.6, h:w*0.3, rot:0});
    // sofa facing tv
    if(tvSide==='top'){
      c.furniture.push({type:'sofa', x:l*0.3, y:w*0.55, w:l*0.4, h:3, rot:0});
    } else {
      c.furniture.push({type:'sofa', x:4, y:w*0.25, w:3, h:w*0.4, rot:90});
    }
    c.furniture.push({type:'center-table', x:l*0.42, y:w*0.42, w:4, h:2.5, rot:0});
    if(style==='Family Style' || style==='Spacious Layout'){
      c.furniture.push({type:'chair', x:l*0.75, y:w*0.55, w:2.5, h:2.5, rot:0});
      c.furniture.push({type:'chair', x:l*0.75, y:w*0.75, w:2.5, h:2.5, rot:0});
    }
    if(style==='Luxury' || style==='Premium Contemporary'){
      c.furniture.push({type:'side-table', x:l*0.2, y:w*0.75, w:2, h:2, rot:0});
    }
    out.push(c);
  }
  return out;
}

function bedroomVariants(l=30,w=20){
  const names=['Modern Bedroom','Minimal Bedroom','Luxury Bedroom','Master Bedroom','Family Bedroom','Window-Focused Bedroom','Wardrobe-Focused Bedroom','Furniture-Optimized Bedroom','Balcony Connected Bedroom','Premium Contemporary Bedroom'];
  const out=[];
  for(let i=0;i<10;i++){
    const style = names[i];
    const c = baseConfig('bedroom', style, i, style.replace(' Bedroom',''), l, w);
    c.doors.push({side:'bottom', pos:0.2, width:3});
    c.windows.push({side:'top', pos:0.75, width: style.includes('Window')?9:5, kind: style.includes('Window')?'large':'small'});
    c.furniture.push({type:'bed', x:l*0.1, y:w*0.15, w: l*0.35, h:w*0.5, rot:0});
    c.furniture.push({type:'side-table', x:l*0.1, y:w*0.68, w:2, h:2, rot:0});
    c.furniture.push({type:'wardrobe', x:l*0.62, y:1.5, w: style.includes('Wardrobe')? l*0.34: l*0.26, h:2, rot:0});
    if(style==='Master' || style.includes('Master') || style.includes('Attached')){
      c.furniture.push({type:'desk', x:l*0.62, y:w*0.55, w:4, h:2, rot:0});
    }
    if(style.includes('Balcony')){
      c.doors.push({side:'right', pos:0.8, kind:'sliding', width:4});
    }
    if(style==='Furniture-Optimized Bedroom'){
      c.furniture.push({type:'chair', x:l*0.55, y:w*0.75, w:2,h:2, rot:0});
    }
    out.push(c);
  }
  return out;
}

function bathroomVariants(l=30,w=20){
  const names=['Compact Modern','Luxury','Minimal','Separate Wet/Dry Zone','Shower Focused','Bathtub Layout','Family Bathroom','Corner Layout','Premium Contemporary','Smart Space Optimized'];
  const out=[];
  for(let i=0;i<10;i++){
    const style=names[i];
    const c = baseConfig('bathroom', `Bathroom — ${style}`, i, style, l, w);
    c.doors.push({side:'bottom', pos:0.18, width:2.5});
    c.windows.push({side:'top', pos:0.8, width:2.5, kind:'ventilation'});
    c.furniture.push({type:'toilet', x:l*0.08, y:w*0.6, w:2.2, h:2.6, rot:0});
    c.furniture.push({type:'basin', x:l*0.08, y:w*0.12, w:2.4, h:1.6, rot:0});
    if(style.includes('Bathtub')){
      c.furniture.push({type:'bathtub', x:l*0.45, y:1.2, w: l*0.5, h:3, rot:0});
    } else {
      c.furniture.push({type:'shower', x:l*0.55, y:1.2, w:3.2, h:3.2, rot:0});
      if(style.includes('Wet/Dry') || style.includes('Family')){
        c.furniture.push({type:'shower', x:l*0.72, y:1.2, w:3.2, h:3.2, rot:0});
      }
    }
    out.push(c);
  }
  return out;
}

function diningVariants(l=30,w=20){
  const names=['Simple','Modern','Luxury','Open Kitchen Connected','Family Dining','Window Side','Space Optimized','Large Family Table','Contemporary','Premium Layout'];
  const out=[];
  for(let i=0;i<10;i++){
    const style=names[i];
    const c = baseConfig('dining-room', `Dining Room — ${style}`, i, style, l, w);
    c.doors.push({side:'bottom', pos:0.15, width:3});
    if(style==='Open Kitchen Connected') c.doors.push({side:'right', pos:0.5, kind:'double', width:5});
    c.windows.push({side:'top', pos: style==='Window Side'?0.5:0.75, width: style==='Window Side'?9:5, kind: style==='Window Side'?'large':'small'});
    const bigTable = style==='Large Family Table' || style==='Family Dining';
    c.furniture.push({type:'dining-table', x:l*0.32, y:w*0.32, w: bigTable? l*0.5: l*0.36, h: bigTable? w*0.4: w*0.32, rot:0});
    const chairPositions = bigTable ? 8 : 6;
    for(let k=0;k<chairPositions;k++){
      const side = k%2===0?'top':'bottom';
      const cx = l*0.32 + (k%4)* (l*0.5/4);
      c.furniture.push({type:'chair', x:cx, y: side==='top'? w*0.32-2.2 : w*0.32+ (bigTable?w*0.4:w*0.32)+0.3, w:1.8,h:1.8, rot:0});
    }
    out.push(c);
  }
  return out;
}

function kitchenVariants(l=30,w=20){
  const names=['Straight Kitchen','L-Shaped Kitchen','U-Shaped Kitchen','Parallel Kitchen','Island Kitchen','Modern Kitchen','Compact Kitchen','Family Kitchen','Luxury Kitchen','Smart Space-Saving Kitchen'];
  const out=[];
  for(let i=0;i<10;i++){
    const style=names[i];
    const c = baseConfig('kitchen', `Kitchen — ${style}`, i, style, l, w);
    c.doors.push({side:'bottom', pos:0.15, width:3});
    c.windows.push({side:'top', pos:0.6, width:5});
    c.furniture.push({type:'sink', x:l*0.1, y:1.2, w:3, h:2, rot:0});
    c.furniture.push({type:'counter', x:l*0.32, y:1.2, w: l*0.4, h:2, rot:0});
    c.furniture.push({type:'fridge', x:l*0.82, y:1.2, w:2.6, h:2.6, rot:0});
    if(style==='L-Shaped Kitchen' || style==='U-Shaped Kitchen' || style==='Compact Kitchen'){
      c.furniture.push({type:'counter', x:1.2, y:3.5, w:2, h: w*0.4, rot:0});
    }
    if(style==='U-Shaped Kitchen'){
      c.furniture.push({type:'counter', x:l*0.82, y:3.5, w:2, h: w*0.4, rot:0});
    }
    if(style==='Parallel Kitchen'){
      c.furniture.push({type:'counter', x:l*0.15, y:w*0.7, w: l*0.6, h:2, rot:0});
    }
    if(style==='Island Kitchen' || style==='Luxury Kitchen'){
      c.furniture.push({type:'island', x:l*0.35, y:w*0.55, w: l*0.3, h:3, rot:0});
    }
    out.push(c);
  }
  return out;
}

function drawingRoomVariants(l=30,w=20){
  const out=[];
  for(let i=0;i<10;i++){
    const style = STYLE_NAMES_MAJOR[i];
    const c = baseConfig('drawing-room', `Drawing Room — ${style}`, i, style, l, w);
    c.doors.push({side:'bottom', pos:0.2, width:3.5});
    c.windows.push({side:'top', pos:0.6, width: style==='Window Focused'?9:5, kind: style==='Window Focused'?'large':'small'});
    c.furniture.push({type:'sofa', x:l*0.1, y:w*0.15, w:l*0.4, h:3, rot:0});
    c.furniture.push({type:'chair', x:l*0.62, y:w*0.15, w:2.5,h:2.5, rot:0});
    c.furniture.push({type:'chair', x:l*0.62, y:w*0.42, w:2.5,h:2.5, rot:0});
    c.furniture.push({type:'center-table', x:l*0.32, y:w*0.55, w:4,h:2.6, rot:0});
    if(style.includes('TV')||style==='Premium Contemporary') c.furniture.push({type:'tv', x:l*0.35, y:w*0.85, w:l*0.25,h:0.6, rot:0});
    out.push(c);
  }
  return out;
}

// generic generator for the remaining room library (guest, study, family, prayer, balcony, laundry, store, garage, staircase)
function genericVariants(roomType, label, l=30, w=20, mainFurniture=['shelf']){
  const out=[];
  for(let i=0;i<10;i++){
    const style = STYLE_NAMES_GENERIC[i];
    const c = baseConfig(roomType, `${label} — ${style}`, i, style, l, w);
    c.doors.push({side:'bottom', pos:0.2, kind: roomType==='garage'?'sliding': roomType==='balcony'?'sliding':'single', width: roomType==='garage'?8: roomType==='balcony'?5:3});
    if(roomType!=='staircase'){
      c.windows.push({side:'top', pos:0.7, width: roomType==='balcony'?0:4, kind:'small'});
    }
    let cx = l*0.15, cy = w*0.2;
    mainFurniture.forEach((type,k)=>{
      let fw=4, fh=3;
      if(type==='bed'){fw=l*0.35; fh=w*0.5;}
      if(type==='wardrobe'){fw=l*0.26; fh=2;}
      if(type==='desk'){fw=4; fh=2;}
      if(type==='shelf'){fw=2; fh=w*0.4;}
      if(type==='prayer-mat'){fw=4; fh=6;}
      if(type==='car'){fw=l*0.5; fh=w*0.6;}
      if(type==='stairs'){fw=6; fh=w*0.8;}
      if(type==='washing-machine'){fw=2.6; fh=2.6;}
      if(type==='side-table'){fw=2; fh=2;}
      if(type==='chair'){fw=2.2; fh=2.2;}
      if(type==='sofa'){fw=l*0.4; fh=3;}
      if(type==='tv'){fw=l*0.25; fh=0.6;}
      if(type==='center-table'){fw=4; fh=2.5;}
      const x = cx + k*(l*0.32);
      const y = cy + (k%2)*(w*0.35);
      c.furniture.push({type, x: Math.min(x, l-fw-1), y: Math.min(y, w-fh-1), w:fw, h:fh, rot: (roomType==='staircase')?0:0});
    });
    out.push(c);
  }
  return out;
}

function getVariants(roomType, l, w){
  const meta = ROOM_TYPES[roomType];
  if(!meta) return [];
  return meta.gen(l||meta.defaultLen, w||meta.defaultWid);
}

/* ------------------------- 5. LAND / FLOOR / ROOM RECOMMENDATION ------------------------- */

function computeLandAnalysis(){
  const len = +document.getElementById('landLength').value || 0;
  const wid = +document.getElementById('landWidth').value || 0;
  const roadSide = document.getElementById('roadSide').value;
  const st = state.settings;
  const area = len*wid;
  const setbackW = st.setbackLeft + st.setbackRight;
  const setbackL = st.setbackFront + st.setbackRear;
  const buildableLen = Math.max(len - setbackL, 0);
  const buildableWid = Math.max(wid - setbackW, 0);
  const buildable = buildableLen*buildableWid;
  const open = Math.max(area - buildable, 0);

  state.land = { length:len, width:wid, roadSide, area, buildable, open, buildableLen, buildableWid };

  const req = {
    familySize: +document.getElementById('familySize').value || 1,
    bedrooms: +document.getElementById('reqBedrooms').value || 0,
    bathrooms: +document.getElementById('reqBathrooms').value || 0,
    living: document.getElementById('reqLiving').checked,
    dining: document.getElementById('reqDining').checked,
    kitchen: document.getElementById('reqKitchen').checked,
    balcony: document.getElementById('reqBalcony').checked,
    parking: document.getElementById('reqParking').checked,
    stair: document.getElementById('reqStair').checked,
    other: document.getElementById('reqOther').value,
    floorsPref: document.getElementById('floorsPref').value,
  };
  state.requirements = req;

  recommendFloors();
  recommendRooms();
  renderAnalysis();
  renderDashboard();
}

function recommendFloors(){
  const {area, buildable} = state.land;
  const req = state.requirements;
  const minRoomArea = state.settings.minRoomLen * state.settings.minRoomWid;
  const roomsWanted = req.bedrooms + req.bathrooms + (req.living?1:0) + (req.dining?1:0) + (req.kitchen?1:0);
  const areaNeeded = roomsWanted * minRoomArea;

  let recommended, reasoning;
  if(req.floorsPref !== 'auto'){
    recommended = +req.floorsPref;
    reasoning = 'Using your manually selected floor count.';
  } else if(buildable <= 0){
    recommended = 1;
    reasoning = 'Setbacks leave little buildable footprint — a single floor is safest to evaluate first.';
  } else {
    const floorsNeeded = Math.max(1, Math.ceil(areaNeeded / buildable));
    if(buildable < 900){ recommended = Math.min(floorsNeeded,1)||1; reasoning='Small land — Ground Floor / 1 Floor suggested.'; }
    else if(buildable < 2200){ recommended = Math.min(Math.max(floorsNeeded,1),3); reasoning='Medium land — 1 to 3 floors is workable depending on room count.'; }
    else { recommended = Math.min(Math.max(floorsNeeded,1),4); reasoning='Large land — multiple floor options are feasible.'; }
  }
  state.floorPlanCalc = { recommendedFloors: recommended, reasoning, roomsWanted, areaNeeded };
}

function recommendRooms(){
  const req = state.requirements;
  const floors = state.floorPlanCalc.recommendedFloors;
  const minLen = state.settings.minRoomLen, minWid = state.settings.minRoomWid;

  // build a flat list of required rooms
  const flat = [];
  for(let i=0;i<req.bedrooms;i++) flat.push({type: i===0?'bedroom':'bedroom', name: i===0?'Master Bedroom':`Bedroom ${i+1}`});
  for(let i=0;i<req.bathrooms;i++) flat.push({type:'bathroom', name: req.bathrooms>1?`Bathroom ${i+1}`:'Bathroom'});
  if(req.living) flat.push({type:'living-room', name:'Living Room'});
  if(req.dining) flat.push({type:'dining-room', name:'Dining Room'});
  if(req.kitchen) flat.push({type:'kitchen', name:'Kitchen'});
  if(req.balcony) flat.push({type:'balcony', name:'Balcony'});
  if(req.parking) flat.push({type:'garage', name:'Parking'});
  if(req.stair && floors>1) flat.push({type:'staircase', name:'Staircase'});

  // distribute rooms across floors: ground floor gets common areas + parking + first bedroom, rest spread bedrooms/bathrooms
  const floorsArr = [];
  for(let f=0; f<floors; f++) floorsArr.push({ floorIndex:f, name: f===0?'Ground Floor': ordinal(f)+' Floor', rooms:[] });

  const common = flat.filter(r=>['living-room','dining-room','kitchen','garage','staircase'].includes(r.type));
  const bedroomsList = flat.filter(r=>r.type==='bedroom');
  const bathroomsList = flat.filter(r=>r.type==='bathroom');
  const balconyList = flat.filter(r=>r.type==='balcony');

  common.forEach(r=> floorsArr[0].rooms.push(r));
  if(bedroomsList[0]) floorsArr[0].rooms.push(bedroomsList[0]);
  if(bathroomsList[0]) floorsArr[0].rooms.push(bathroomsList[0]);

  let bi=1, thi=1, bali=0;
  for(let f=1; f<floors; f++){
    while(bi<bedroomsList.length && (bedroomsList.length-bi) >= (floors-f-1) ) { floorsArr[f].rooms.push(bedroomsList[bi]); bi++; if(floorsArr[f].rooms.filter(r=>r.type==='bedroom').length>=Math.ceil(bedroomsList.length/Math.max(floors-1,1))) break; }
    if(thi<bathroomsList.length){ floorsArr[f].rooms.push(bathroomsList[thi]); thi++; }
    if(bali<balconyList.length){ floorsArr[f].rooms.push(balconyList[bali]); bali++; }
  }
  // leftover bedrooms/bathrooms dump onto last floor
  while(bi<bedroomsList.length){ floorsArr[floors-1].rooms.push(bedroomsList[bi]); bi++; }
  while(thi<bathroomsList.length){ floorsArr[floors-1].rooms.push(bathroomsList[thi]); thi++; }
  if(floors===1){ balconyList.forEach(b=>floorsArr[0].rooms.push(b)); }

  // assign dimensions: honor configured minimum; scale down slightly if buildable area is tight, never below minimum (flag instead)
  const totalRoomsCount = flat.length || 1;
  const perRoomBudget = state.land.buildable>0 ? state.land.buildable/totalRoomsCount : minLen*minWid;
  const scaleFactor = Math.min(1, Math.max(0.55, perRoomBudget/(minLen*minWid)));

  floorsArr.forEach(fl=>{
    fl.rooms = fl.rooms.map((r,idx)=>{
      let len = minLen, wid = minWid;
      if(scaleFactor < 1){
        // keep at configured minimum in the main recommendation per spec; note when land is tight instead of shrinking below minimum
      }
      const id = `${fl.floorIndex}-${r.type}-${idx}`;
      return { id, type:r.type, name:r.name, length:len, width:wid, area:len*wid };
    });
  });

  const tightLand = perRoomBudget < minLen*minWid;
  state.roomPlan = { floors: floorsArr, tightLand };
}

function ordinal(n){ const s=["th","st","nd","rd"], v=n%100; return n + (s[(v-20)%10]||s[v]||s[0]); }

/* ------------------------- 6. UI: NAV / DASHBOARD ------------------------- */

const VIEW_TITLES = {
  dashboard:['Dashboard','Your project at a glance'],
  land:['Land Calculator','Enter land size and requirements'],
  rooms:['Room Planner','Smart room count and dimensions'],
  library:['Design Library','10 visual 2D designs per room'],
  libraryAll:['2D Design Library','Browse every room category'],
  customizer:['Custom Designer','Edit doors, windows and furniture'],
  floorplan:['Complete Floor Plan','Combined multi-floor house plan'],
  saved:['Saved Designs','Projects stored on this device'],
  export:['Export','Download PDF, PNG or print'],
  assistant:['AI Design Assistant','Ask for layout guidance'],
  settings:['Settings','Configure design rules'],
};

function switchView(view, opts={}){
  document.querySelectorAll('.view').forEach(v=>v.classList.remove('active'));
  document.querySelectorAll('.nav-btn').forEach(b=>b.classList.remove('active'));
  const target = document.getElementById('view-'+view);
  if(target) target.classList.add('active');
  const navBtn = [...document.querySelectorAll('.nav-btn')].find(b=>b.dataset.view===view && (!opts.room || b.dataset.room===opts.room));
  if(navBtn) navBtn.classList.add('active');
  const t = VIEW_TITLES[view] || [view,''];
  document.getElementById('viewTitle').textContent = t[0];
  document.getElementById('viewSubtitle').textContent = t[1];

  if(view==='library'){ state.currentLibraryRoom = opts.room || state.currentLibraryRoom; renderLibrary(); }
  if(view==='libraryAll') renderCategoryGrid();
  if(view==='rooms') renderRoomPlanner();
  if(view==='customizer') renderCustomizer();
  if(view==='floorplan') renderFloorPlanView();
  if(view==='saved') renderSavedProjects();
  if(view==='settings') fillSettingsForm();
  if(view==='dashboard') renderDashboard();
}

function renderDashboard(){
  document.getElementById('statLandArea').textContent = state.land ? `${state.land.area.toLocaleString()} ft²` : '—';
  document.getElementById('statLandDims').textContent = state.land ? `${state.land.length} × ${state.land.width} ${state.unit}` : 'Enter land size to begin';
  document.getElementById('statFloors').textContent = state.floorPlanCalc ? state.floorPlanCalc.recommendedFloors : '—';
  const roomCount = state.roomPlan ? state.roomPlan.floors.reduce((a,f)=>a+f.rooms.length,0) : 0;
  document.getElementById('statRooms').textContent = roomCount;
  document.getElementById('statDesigns').textContent = Object.keys(state.selectedDesigns).length;
  document.getElementById('statSaved').textContent = state.savedProjects.length;

  const panel = document.getElementById('dashboardPlanPanel');
  if(state.land){
    panel.style.display='block';
    document.getElementById('dashboardSummary').innerHTML = `
      <div class="analysis-grid">
        <div class="analysis-item"><div class="k">Buildable area</div><div class="v">${state.land.buildable.toFixed(0)} ft²</div></div>
        <div class="analysis-item"><div class="k">Open space</div><div class="v">${state.land.open.toFixed(0)} ft²</div></div>
        <div class="analysis-item"><div class="k">Recommended floors</div><div class="v">${state.floorPlanCalc.recommendedFloors}</div></div>
        <div class="analysis-item"><div class="k">Rooms recommended</div><div class="v">${roomCount}</div></div>
      </div>
      <p class="hint" style="margin-top:10px;">${esc(state.floorPlanCalc.reasoning)}</p>`;
  } else { panel.style.display='none'; }
}

/* ------------------------- LAND FORM / ANALYSIS RENDER ------------------------- */

function renderAnalysis(){
  const land = state.land;
  const g = document.getElementById('analysisGrid');
  g.innerHTML = `
    <div class="analysis-item"><div class="k">Total land area</div><div class="v">${land.area.toLocaleString()} ${state.unit==='ft'?'ft²':'m²'}</div></div>
    <div class="analysis-item"><div class="k">Buildable area</div><div class="v">${land.buildable.toFixed(0)} ${state.unit==='ft'?'ft²':'m²'}</div></div>
    <div class="analysis-item"><div class="k">Approx. open space</div><div class="v">${land.open.toFixed(0)} ${state.unit==='ft'?'ft²':'m²'}</div></div>
    <div class="analysis-item"><div class="k">Suggested floor area</div><div class="v">${(land.buildable*state.floorPlanCalc.recommendedFloors).toFixed(0)} ${state.unit==='ft'?'ft²':'m²'}</div></div>
    <div class="analysis-item"><div class="k">Suggested floors</div><div class="v">${state.floorPlanCalc.recommendedFloors}</div></div>
    <div class="analysis-item"><div class="k">Suggested rooms</div><div class="v">${state.roomPlan.floors.reduce((a,f)=>a+f.rooms.length,0)}</div></div>
  `;
  document.getElementById('landSvgWrap').innerHTML = buildLandBoundarySVG(land, state.settings);
}

function buildLandBoundarySVG(land, st){
  const scale = Math.min(340/land.length, 260/land.width);
  const x0=30, y0=24, pxL=land.length*scale, pxW=land.width*scale;
  const sbF = st.setbackFront*scale, sbR = st.setbackRear*scale, sbL = st.setbackLeft*scale, sbRt = st.setbackRight*scale;
  return `<svg viewBox="0 0 400 320" xmlns="${SVG_NS}">
    <rect x="${x0}" y="${y0}" width="${pxL}" height="${pxW}" fill="#F4F6F9" stroke="#0B1B33" stroke-width="2.4" stroke-dasharray="0"/>
    <rect x="${x0+sbL}" y="${y0+sbF}" width="${Math.max(pxL-sbL-sbRt,0)}" height="${Math.max(pxW-sbF-sbR,0)}" fill="#EAF0FE" stroke="#2555D9" stroke-width="1.6" stroke-dasharray="4,3"/>
    <text x="${x0+pxL/2}" y="${y0-8}" font-size="10" text-anchor="middle" fill="#2555D9" font-family="JetBrains Mono, monospace">${land.length} ${state.unit} (${land.roadSide} — road)</text>
    <text x="${x0-8}" y="${y0+pxW/2}" font-size="10" text-anchor="middle" fill="#2555D9" font-family="JetBrains Mono, monospace" transform="rotate(-90 ${x0-8} ${y0+pxW/2})">${land.width} ${state.unit}</text>
    <text x="${x0+pxL/2}" y="${y0+pxW/2}" font-size="10.5" text-anchor="middle" fill="#33455F" font-family="Inter, sans-serif">Building footprint</text>
    <text x="${x0+pxL/2}" y="${y0+pxW+18}" font-size="9.5" text-anchor="middle" fill="#8894A8" font-family="Inter, sans-serif">dashed = setback / open space boundary</text>
  </svg>`;
}

/* ------------------------- ROOM PLANNER VIEW ------------------------- */

function renderRoomPlanner(){
  if(!state.roomPlan){ document.getElementById('roomPlanBody').innerHTML = `<p class="hint">Enter your land details first in the Land Calculator.</p>`; return; }
  document.getElementById('minRoomSizeHint').textContent = `${state.settings.minRoomLen} × ${state.settings.minRoomWid} ft (${state.settings.minRoomLen*state.settings.minRoomWid} sq ft)`;
  document.getElementById('roomPlanBadge').textContent = state.roomPlan.tightLand ? 'land is tight for configured minimums' : 'fits comfortably';

  const tabs = document.getElementById('floorsTabs');
  tabs.innerHTML='';
  state.roomPlan.floors.forEach((f,i)=>{
    const b = document.createElement('button');
    b.className = 'floor-tab'+(state.activeFloorTab===i?' active':'');
    b.textContent = f.name;
    b.onclick = ()=>{ state.activeFloorTab=i; renderRoomPlanner(); };
    tabs.appendChild(b);
  });

  const fl = state.roomPlan.floors[state.activeFloorTab] || state.roomPlan.floors[0];
  const body = document.getElementById('roomPlanBody');
  if(!fl.rooms.length){ body.innerHTML = `<p class="hint">No rooms assigned to this floor.</p>`; return; }
  body.innerHTML = `<div class="room-plan-grid">${fl.rooms.map(r=>`
    <div class="room-plan-card">
      <h5>${esc(r.name)}</h5>
      <div class="dim">${r.length} × ${r.width} ft</div>
      <div class="area">${r.area} sq ft</div>
      <a class="go" data-room="${r.type}">Browse designs →</a>
    </div>`).join('')}</div>`;
  body.querySelectorAll('.go').forEach(a=> a.onclick = ()=> switchView('library',{room:a.dataset.room}));
}

/* ------------------------- 7. DESIGN LIBRARY ------------------------- */

function renderCategoryGrid(){
  const grid = document.getElementById('catGrid');
  grid.innerHTML = Object.entries(ROOM_TYPES).map(([key,meta])=>`
    <button class="cat-card" data-room="${key}">
      <span class="cnt">10 DESIGNS</span>
      <strong>${esc(meta.label)}</strong>
    </button>`).join('');
  grid.querySelectorAll('.cat-card').forEach(c=> c.onclick=()=> switchView('library',{room:c.dataset.room}));
}

function currentRoomDims(roomType){
  if(state.roomPlan){
    for(const f of state.roomPlan.floors){
      const found = f.rooms.find(r=>r.type===roomType);
      if(found) return [found.length, found.width];
    }
  }
  const meta = ROOM_TYPES[roomType];
  return [meta.defaultLen, meta.defaultWid];
}

function renderLibrary(){
  const roomType = state.currentLibraryRoom;
  const meta = ROOM_TYPES[roomType];
  document.getElementById('libraryRoomTitle').textContent = meta.label;
  const [l,w] = currentRoomDims(roomType);
  const variants = getVariants(roomType, l, w);

  const styleFilter = document.getElementById('styleFilter');
  styleFilter.innerHTML = `<option value="">All Styles</option>` + [...new Set(variants.map(v=>v.style))].map(s=>`<option value="${esc(s)}">${esc(s)}</option>`).join('');

  renderDesignGrid(variants);

  document.getElementById('librarySearch').oninput = ()=> renderDesignGrid(filterVariants(variants));
  styleFilter.onchange = ()=> renderDesignGrid(filterVariants(variants));
  document.getElementById('sizeFilter').onchange = ()=> renderDesignGrid(filterVariants(variants));
}

function filterVariants(variants){
  const q = document.getElementById('librarySearch').value.toLowerCase();
  const style = document.getElementById('styleFilter').value;
  const size = document.getElementById('sizeFilter').value;
  return variants.filter(v=>{
    if(q && !(`${v.name} ${v.style}`.toLowerCase().includes(q))) return false;
    if(style && v.style!==style) return false;
    if(size){
      const a=v.area;
      if(size==='compact' && a>500) return false;
      if(size==='standard' && (a<=500||a>750)) return false;
      if(size==='spacious' && a<=750) return false;
    }
    return true;
  });
}

function renderDesignGrid(variants){
  const grid = document.getElementById('designGrid');
  grid.innerHTML = variants.map((v,i)=>`
    <div class="design-card">
      <div class="design-thumb">
        <span class="design-idx">${String(i+1).padStart(2,'0')}</span>
        <label class="compare-check"><input type="checkbox" data-compare="${v.roomType}|${v.variantIndex}" ${isComparing(v)?'checked':''}/></label>
        ${buildRoomSVG(v)}
      </div>
      <div class="design-info">
        <h5>${esc(v.name.includes('—')?`Design ${String(i+1).padStart(2,'0')}`:v.name)}</h5>
        <div class="design-style">${esc(v.style)}</div>
        <div class="design-meta"><span>${v.lengthFt} × ${v.widthFt} ft</span><span>${v.area} sq ft</span></div>
        <div class="design-actions">
          <button class="btn btn-small btn-ghost" data-preview="${v.roomType}|${v.variantIndex}">Preview</button>
          <button class="btn btn-small" data-select="${v.roomType}|${v.variantIndex}">${isSelected(v)?'Selected ✓':'Select'}</button>
        </div>
      </div>
    </div>`).join('');

  grid.querySelectorAll('[data-preview]').forEach(b=> b.onclick = ()=> openPreview(...b.dataset.preview.split('|')));
  grid.querySelectorAll('[data-select]').forEach(b=> b.onclick = ()=>{ selectDesign(...b.dataset.select.split('|')); renderDesignGrid(filterVariants(variants)); });
  grid.querySelectorAll('[data-compare]').forEach(c=> c.onchange = ()=> toggleCompare(...c.dataset.compare.split('|'), c.checked));

  const bar = document.getElementById('compareBar');
  bar.style.display = state.compareSet.length ? 'flex' : 'none';
  document.getElementById('compareCount').textContent = state.compareSet.length;
}

function isSelected(v){
  return Object.values(state.selectedDesigns).some(s=>s.roomType===v.roomType && s.variantIndex===v.variantIndex);
}
function isComparing(v){ return state.compareSet.some(c=>c.roomType===v.roomType && c.variantIndex===v.variantIndex); }

function selectDesign(roomType, variantIndex){
  state.selectedDesigns[roomType] = { roomType, variantIndex: +variantIndex };
  renderDashboard();
}

function toggleCompare(roomType, variantIndex, checked){
  variantIndex = +variantIndex;
  if(checked){
    if(state.compareSet.length>=3){ alert('You can compare up to 3 designs at a time.'); renderLibrary(); return; }
    state.compareSet.push({roomType, variantIndex});
  } else {
    state.compareSet = state.compareSet.filter(c=>!(c.roomType===roomType && c.variantIndex===variantIndex));
  }
  document.getElementById('compareBar').style.display = state.compareSet.length? 'flex':'none';
  document.getElementById('compareCount').textContent = state.compareSet.length;
}

function openPreview(roomType, variantIndex){
  variantIndex = +variantIndex;
  const [l,w] = currentRoomDims(roomType);
  const v = getVariants(roomType,l,w)[variantIndex];
  document.getElementById('modalBody').innerHTML = `
    <h3 style="font-family:'Space Grotesk';margin:0 0 4px;">${esc(v.name)}</h3>
    <p class="hint" style="margin-bottom:12px;">${esc(v.style)} • ${v.lengthFt} × ${v.widthFt} ft • ${v.area} sq ft</p>
    ${buildRoomSVG(v)}
    <div class="design-actions" style="margin-top:14px;">
      <button class="btn" id="modalSelectBtn">Select Design</button>
      <button class="btn btn-ghost" id="modalCustomizeBtn">Customize</button>
    </div>`;
  document.getElementById('modalSelectBtn').onclick = ()=>{ selectDesign(roomType,variantIndex); closeModal('previewModal'); renderLibrary(); };
  document.getElementById('modalCustomizeBtn').onclick = ()=>{ closeModal('previewModal'); state.customRooms[roomType] = JSON.parse(JSON.stringify(v)); switchView('customizer'); document.getElementById('customizerRoomSelect').value = roomType; renderCustomizer(); };
  openModal('previewModal');
}

function openModal(id){ document.getElementById(id).classList.add('open'); }
function closeModal(id){ document.getElementById(id).classList.remove('open'); }

document.addEventListener('DOMContentLoaded', ()=>{
  document.getElementById('modalClose').onclick = ()=> closeModal('previewModal');
  document.getElementById('compareModalClose').onclick = ()=> closeModal('compareModal');
  document.getElementById('previewModal').onclick = e=>{ if(e.target.id==='previewModal') closeModal('previewModal'); };
  document.getElementById('compareModal').onclick = e=>{ if(e.target.id==='compareModal') closeModal('compareModal'); };
  document.getElementById('btnCompare').onclick = renderCompareModal;
  document.getElementById('btnClearCompare').onclick = ()=>{ state.compareSet=[]; renderLibrary(); };
});

function renderCompareModal(){
  if(!state.compareSet.length) return;
  const rows = state.compareSet.map(c=>{
    const [l,w]=currentRoomDims(c.roomType);
    return getVariants(c.roomType,l,w)[c.variantIndex];
  });
  document.getElementById('compareModalBody').innerHTML = `
    <h3 style="font-family:'Space Grotesk';margin:0 0 14px;">Design comparison</h3>
    <div style="display:grid; grid-template-columns:repeat(${rows.length},1fr); gap:16px;">
      ${rows.map(v=>`<div>${buildRoomSVG(v)}<table class="schedule" style="margin-top:8px;">
        <tr><th>Style</th><td>${esc(v.style)}</td></tr>
        <tr><th>Size</th><td class="num">${v.lengthFt}×${v.widthFt} ft</td></tr>
        <tr><th>Area</th><td class="num">${v.area} sq ft</td></tr>
        <tr><th>Furniture</th><td>${v.furniture.length} items</td></tr>
        <tr><th>Doors</th><td>${v.doors.length}</td></tr>
        <tr><th>Windows</th><td>${v.windows.length}</td></tr>
      </table></div>`).join('')}
    </div>`;
  openModal('compareModal');
}

/* ------------------------- 8. CUSTOM DESIGNER (drag & drop) ------------------------- */

let editorState = null; // deep-copy config being edited
let selectedItemIndex = null;
let dragInfo = null;

function initCustomizerRoomSelect(){
  const sel = document.getElementById('customizerRoomSelect');
  sel.innerHTML = Object.entries(ROOM_TYPES).map(([k,m])=>`<option value="${k}">${esc(m.label)}</option>`).join('');
  sel.onchange = ()=> renderCustomizer();
}

function renderCustomizer(){
  const sel = document.getElementById('customizerRoomSelect');
  if(!sel.options.length) initCustomizerRoomSelect();
  const roomType = sel.value || state.currentLibraryRoom;
  sel.value = roomType;

  if(!state.customRooms[roomType]){
    const [l,w] = currentRoomDims(roomType);
    const chosen = state.selectedDesigns[roomType];
    const variants = getVariants(roomType,l,w);
    const base = chosen ? variants[chosen.variantIndex] : variants[0];
    state.customRooms[roomType] = JSON.parse(JSON.stringify(base));
  }
  editorState = state.customRooms[roomType];
  selectedItemIndex = null;
  document.getElementById('edRoomLength').value = editorState.lengthFt;
  document.getElementById('edRoomWidth').value = editorState.widthFt;
  buildFurniturePalette();
  drawEditor();
  wireEditorButtons(roomType);
}

function buildFurniturePalette(){
  const items = ['bed','wardrobe','side-table','sofa','dining-table','chair','tv','center-table','counter','fridge','sink','island','toilet','basin','shower','bathtub','desk','shelf','prayer-mat','washing-machine'];
  document.getElementById('furniturePalette').innerHTML = items.map(t=>`<button data-furn="${t}">+ ${t.replace('-',' ')}</button>`).join('');
  document.querySelectorAll('[data-furn]').forEach(b=> b.onclick = ()=> addFurniture(b.dataset.furn));
}

function addFurniture(type){
  const dims = { bed:[7,6], wardrobe:[5,2], 'side-table':[2,2], sofa:[8,3], 'dining-table':[6,4], chair:[2,2], tv:[4,0.6], 'center-table':[4,2.5], counter:[6,2], fridge:[2.6,2.6], sink:[3,2], island:[6,3], toilet:[2.2,2.6], basin:[2.4,1.6], shower:[3.2,3.2], bathtub:[5,3], desk:[4,2], shelf:[2,4], 'prayer-mat':[4,6], 'washing-machine':[2.6,2.6] }[type] || [3,3];
  editorState.furniture.push({ type, x: Math.max(1,editorState.lengthFt/2-dims[0]/2), y: Math.max(1,editorState.widthFt/2-dims[1]/2), w:dims[0], h:dims[1], rot:0 });
  selectedItemIndex = editorState.furniture.length-1;
  drawEditor();
}

function wireEditorButtons(roomType){
  document.getElementById('btnApplyRoomSize').onclick = ()=>{
    editorState.lengthFt = Math.max(4, +document.getElementById('edRoomLength').value||editorState.lengthFt);
    editorState.widthFt = Math.max(4, +document.getElementById('edRoomWidth').value||editorState.widthFt);
    editorState.area = editorState.lengthFt*editorState.widthFt;
    validateLayout();
    drawEditor();
  };
  document.querySelectorAll('[data-add]').forEach(b=>{
    b.onclick = ()=>{
      const [kind,sub] = b.dataset.add.split('-');
      if(kind==='door'){
        editorState.doors.push({side:'bottom', pos:0.5, kind: sub==='single'?'single':sub, width: sub==='double'?5:sub==='sliding'?4:3});
      } else {
        editorState.windows.push({side:'top', pos:0.5, kind: sub==='small'?'small':sub, width: sub==='large'?9:sub==='vent'?2.5:4});
      }
      drawEditor();
    };
  });
  document.getElementById('btnRotateSelected').onclick = ()=>{
    if(selectedItemIndex==null) return;
    editorState.furniture[selectedItemIndex].rot = (editorState.furniture[selectedItemIndex].rot+90)%360;
    drawEditor();
  };
  document.getElementById('btnDeleteSelected').onclick = ()=>{
    if(selectedItemIndex==null) return;
    editorState.furniture.splice(selectedItemIndex,1);
    selectedItemIndex=null;
    drawEditor();
  };
  document.getElementById('btnResetRoom').onclick = ()=>{
    delete state.customRooms[roomType];
    renderCustomizer();
  };
  document.getElementById('btnSaveCustomRoom').onclick = ()=>{
    validateLayout();
    alert(`${ROOM_TYPES[roomType].label} customization saved to project.`);
  };
}

function drawEditor(){
  const wrap = document.getElementById('editorCanvas');
  wrap.innerHTML = buildRoomSVG(editorState);
  const svg = wrap.querySelector('svg');
  const {scale,x0,y0} = fitRoom(editorState.lengthFt, editorState.widthFt);

  // overlay invisible draggable hit-rects matching furniture items
  editorState.furniture.forEach((item,idx)=>{
    const px = x0+item.x*scale, py=y0+item.y*scale, pw=item.w*scale, ph=item.h*scale;
    const rect = document.createElementNS(SVG_NS,'rect');
    rect.setAttribute('x',px); rect.setAttribute('y',py); rect.setAttribute('width',pw); rect.setAttribute('height',ph);
    rect.setAttribute('fill', idx===selectedItemIndex ? 'rgba(37,85,217,.18)':'transparent');
    rect.setAttribute('stroke', idx===selectedItemIndex ? '#2555D9':'transparent');
    rect.setAttribute('stroke-width','1.4');
    rect.setAttribute('stroke-dasharray','3,2');
    rect.style.cursor='grab';
    rect.addEventListener('mousedown', e=> startDrag(e, idx, svg));
    rect.addEventListener('touchstart', e=> startDrag(e.touches[0], idx, svg), {passive:true});
    rect.addEventListener('click', ()=>{ selectedItemIndex=idx; updateSelectedPanel(); drawEditor(); });
    svg.appendChild(rect);
  });
  updateSelectedPanel();
  validateLayout();
}

function startDrag(e, idx, svg){
  selectedItemIndex = idx;
  const {scale,x0,y0} = fitRoom(editorState.lengthFt, editorState.widthFt);
  const rectBox = svg.getBoundingClientRect();
  const viewScale = rectBox.width / CANVAS_W;
  dragInfo = { idx, startX:e.clientX, startY:e.clientY, origX:editorState.furniture[idx].x, origY:editorState.furniture[idx].y, scale, viewScale };
  window.addEventListener('mousemove', onDrag);
  window.addEventListener('mouseup', endDrag);
  window.addEventListener('touchmove', onDragTouch, {passive:false});
  window.addEventListener('touchend', endDrag);
}
function onDrag(e){ dragMove(e.clientX, e.clientY); }
function onDragTouch(e){ e.preventDefault(); dragMove(e.touches[0].clientX, e.touches[0].clientY); }
function dragMove(clientX, clientY){
  if(!dragInfo) return;
  const dxPx = (clientX-dragInfo.startX)/dragInfo.viewScale;
  const dyPx = (clientY-dragInfo.startY)/dragInfo.viewScale;
  const item = editorState.furniture[dragInfo.idx];
  const item0 = { x: dragInfo.origX + dxPx/dragInfo.scale, y: dragInfo.origY + dyPx/dragInfo.scale };
  item.x = Math.max(0, Math.min(editorState.lengthFt-item.w, item0.x));
  item.y = Math.max(0, Math.min(editorState.widthFt-item.h, item0.y));
  drawEditor();
}
function endDrag(){
  dragInfo=null;
  window.removeEventListener('mousemove', onDrag);
  window.removeEventListener('mouseup', endDrag);
  window.removeEventListener('touchmove', onDragTouch);
  window.removeEventListener('touchend', endDrag);
}

function updateSelectedPanel(){
  const panel = document.getElementById('selectedItemPanel');
  if(selectedItemIndex==null || !editorState.furniture[selectedItemIndex]){ panel.innerHTML = 'Click an item on the plan to edit it.'; return; }
  const it = editorState.furniture[selectedItemIndex];
  panel.innerHTML = `<strong>${esc(it.type.replace('-',' '))}</strong><br/>
    <label style="margin-top:8px;">W (ft) <input type="number" id="itW" value="${it.w.toFixed(1)}" step="0.5"/></label>
    <label>H (ft) <input type="number" id="itH" value="${it.h.toFixed(1)}" step="0.5"/></label>`;
  document.getElementById('itW').onchange = e=>{ it.w=Math.max(0.5,+e.target.value); drawEditor(); };
  document.getElementById('itH').onchange = e=>{ it.h=Math.max(0.5,+e.target.value); drawEditor(); };
}

// Smart validation: overlap, out-of-bounds, min size
function validateLayout(){
  const msgEl = document.getElementById('validationMsg');
  const st = state.settings;
  const problems=[];
  if(editorState.lengthFt < 4 || editorState.widthFt < 4) problems.push('Room is too small to be usable.');
  if(editorState.lengthFt*editorState.widthFt < st.minRoomLen*st.minRoomWid){
    problems.push(`Below the configured minimum room size (${st.minRoomLen}×${st.minRoomWid} ft). Reduce furniture or select another layout.`);
  }
  editorState.furniture.forEach(it=>{
    if(it.x<0||it.y<0||it.x+it.w>editorState.lengthFt||it.y+it.h>editorState.widthFt) problems.push(`${it.type} extends outside the room boundary.`);
  });
  for(let i=0;i<editorState.furniture.length;i++){
    for(let j=i+1;j<editorState.furniture.length;j++){
      if(rectsOverlap(editorState.furniture[i], editorState.furniture[j])) { problems.push('Two furniture items are overlapping.'); break; }
    }
  }
  msgEl.textContent = problems.length ? '⚠ '+problems[0] : '';
  return problems.length===0;
}
function rectsOverlap(a,b){
  return a.x < b.x+b.w && a.x+a.w > b.x && a.y < b.y+b.h && a.y+a.h > b.y;
}

/* ------------------------- 9. COMPLETE FLOOR PLAN + SCHEDULE ------------------------- */

const PLAN_OPTIONS = {
  A:{ label:'Plan A — Family Layout', desc:'Balanced room sizes for everyday family living.' },
  B:{ label:'Plan B — Modern Layout', desc:'Open-plan common areas, window-focused bedrooms.' },
  C:{ label:'Plan C — Maximum Room Layout', desc:'Prioritizes room count within the buildable area.' },
  D:{ label:'Plan D — Luxury Layout', desc:'Larger common areas and premium-style fixtures.' },
  E:{ label:'Plan E — Space Optimized Layout', desc:'Compact, space-saving furniture arrangement.' },
};
const PLAN_STYLE_HINT = { A:'Family', B:'Modern', C:'Compact', D:'Luxury', E:'Space-Saving' };

function renderFloorPlanView(){
  if(!state.roomPlan){ document.getElementById('completeFloorPlanBody').innerHTML='<p class="hint">Complete the Land Calculator first.</p>'; return; }
  const opts = document.getElementById('planOptions');
  opts.innerHTML = Object.entries(PLAN_OPTIONS).map(([k,v])=>`
    <button class="plan-opt ${state.activePlanOption===k?'active':''}" data-plan="${k}"><strong>${esc(v.label)}</strong><br/><span style="font-weight:400;">${esc(v.desc)}</span></button>`).join('');
  opts.querySelectorAll('[data-plan]').forEach(b=> b.onclick=()=>{ state.activePlanOption=b.dataset.plan; renderFloorPlanView(); });

  const body = document.getElementById('completeFloorPlanBody');
  const styleHint = PLAN_STYLE_HINT[state.activePlanOption];
  body.innerHTML = state.roomPlan.floors.map(fl=>{
    const cards = fl.rooms.map(r=>{
      const variants = getVariants(r.type, r.length, r.width);
      const match = variants.find(v=>v.style.toLowerCase().includes(styleHint.toLowerCase())) || variants[0];
      return `<div class="design-card"><div class="design-thumb">${buildRoomSVG(match)}</div>
        <div class="design-info"><h5>${esc(r.name)}</h5><div class="design-meta"><span>${r.length}×${r.width} ft</span><span>${r.area} sq ft</span></div></div></div>`;
    }).join('');
    return `<div class="floor-block"><h4>${esc(fl.name)}</h4><div class="design-grid">${cards}</div></div>`;
  }).join('');

  renderRoomSchedule();
}

function renderRoomSchedule(){
  const wrap = document.getElementById('roomScheduleWrap');
  if(!state.roomPlan){ wrap.innerHTML=''; return; }
  let totalArea=0;
  const rows = state.roomPlan.floors.flatMap(fl=> fl.rooms.map(r=>{ totalArea+=r.area; return `<tr><td>${esc(fl.name)}</td><td>${esc(r.name)}</td><td class="num">${r.length} ft</td><td class="num">${r.width} ft</td><td class="num">${r.area} sq ft</td></tr>`; })).join('');
  wrap.innerHTML = `<table class="schedule">
    <thead><tr><th>Floor</th><th>Room</th><th>Length</th><th>Width</th><th>Area</th></tr></thead>
    <tbody>${rows}</tbody>
    <tfoot><tr><td colspan="4" style="font-weight:700;">Total floor area</td><td class="num" style="font-weight:700;">${totalArea} sq ft</td></tr></tfoot>
  </table>`;
}

/* ------------------------- 10. SAVE / EXPORT ------------------------- */

function renderSavedProjects(){
  const grid = document.getElementById('savedProjectsGrid');
  if(!state.savedProjects.length){ grid.innerHTML = '<p class="hint">No saved projects yet. Use Export → Save Project.</p>'; return; }
  grid.innerHTML = state.savedProjects.map((p,i)=>`
    <div class="saved-card">
      <h5>${esc(p.name)}</h5>
      <p>${p.land.length}×${p.land.width} ${state.unit} · ${p.floors} floor(s)</p>
      <p>${p.rooms} rooms · ${p.designs} designs selected</p>
      <p style="color:#8894A8;">${new Date(p.savedAt).toLocaleString()}</p>
      <div class="row">
        <button class="btn btn-small" data-load="${i}">Load</button>
        <button class="btn btn-small btn-danger" data-del="${i}">Delete</button>
      </div>
    </div>`).join('');
  grid.querySelectorAll('[data-load]').forEach(b=> b.onclick = ()=> loadProject(+b.dataset.load));
  grid.querySelectorAll('[data-del]').forEach(b=> b.onclick = ()=>{ state.savedProjects.splice(+b.dataset.del,1); saveJSON('sl2h_projects', state.savedProjects); renderSavedProjects(); renderDashboard(); });
}

function loadProject(i){
  const p = state.savedProjects[i];
  if(!p) return;
  document.getElementById('landLength').value = p.land.length;
  document.getElementById('landWidth').value = p.land.width;
  document.getElementById('roadSide').value = p.land.roadSide;
  document.getElementById('familySize').value = p.req.familySize;
  document.getElementById('reqBedrooms').value = p.req.bedrooms;
  document.getElementById('reqBathrooms').value = p.req.bathrooms;
  document.getElementById('reqLiving').checked = p.req.living;
  document.getElementById('reqDining').checked = p.req.dining;
  document.getElementById('reqKitchen').checked = p.req.kitchen;
  document.getElementById('reqBalcony').checked = p.req.balcony;
  document.getElementById('reqParking').checked = p.req.parking;
  document.getElementById('reqStair').checked = p.req.stair;
  document.getElementById('floorsPref').value = p.req.floorsPref;
  state.selectedDesigns = p.selectedDesigns || {};
  computeLandAnalysis();
  switchView('dashboard');
}

function buildExportPreviewHTML(){
  if(!state.roomPlan) return '<p class="hint">Complete the Land Calculator first.</p>';
  const land = state.land;
  return `
    <div class="panel" id="exportSheet" style="box-shadow:none;">
      <h2 style="font-family:'Space Grotesk';">Smart Land-to-Home — Project Summary</h2>
      <p class="hint">Land: ${land.length}×${land.width} ${state.unit} (${land.area} sq ft) · Recommended floors: ${state.floorPlanCalc.recommendedFloors}</p>
      ${buildLandBoundarySVG(land, state.settings)}
      <h3>Room schedule</h3>
      <div id="exportScheduleTable"></div>
      <h3>Selected designs</h3>
      <div class="design-grid">${Object.values(state.selectedDesigns).map(s=>{
        const [l,w] = currentRoomDims(s.roomType);
        const v = getVariants(s.roomType,l,w)[s.variantIndex];
        return `<div class="design-card"><div class="design-thumb">${buildRoomSVG(v)}</div><div class="design-info"><h5>${esc(v.name)}</h5></div></div>`;
      }).join('') || '<p class="hint">No designs selected yet.</p>'}</div>
      <div class="notice-box" style="margin-top:16px;">This floor plan is a preliminary conceptual design generated from user-provided dimensions and preferences. Structural safety, building codes, setbacks, FAR, fire safety, electrical, plumbing, soil conditions, and local approval requirements must be verified by qualified professionals before construction.</div>
    </div>`;
}

document.addEventListener('DOMContentLoaded', ()=>{
  document.getElementById('btnPrint').onclick = ()=>{
    document.getElementById('exportPreview').innerHTML = buildExportPreviewHTML();
    fillExportSchedule();
    window.print();
  };
  document.getElementById('btnExportPng').onclick = async ()=>{
    document.getElementById('exportPreview').innerHTML = buildExportPreviewHTML();
    fillExportSchedule();
    const el = document.getElementById('exportSheet');
    const canvas = await html2canvas(el, {backgroundColor:'#ffffff', scale:2});
    const link = document.createElement('a');
    link.download = 'floor-plan.png';
    link.href = canvas.toDataURL('image/png');
    link.click();
  };
  document.getElementById('btnExportPdf').onclick = async ()=>{
    document.getElementById('exportPreview').innerHTML = buildExportPreviewHTML();
    fillExportSchedule();
    const el = document.getElementById('exportSheet');
    const canvas = await html2canvas(el, {backgroundColor:'#ffffff', scale:2});
    const { jsPDF } = window.jspdf;
    const pdf = new jsPDF('p','pt','a4');
    const pageW = pdf.internal.pageSize.getWidth();
    const imgH = canvas.height * (pageW/canvas.width);
    pdf.addImage(canvas.toDataURL('image/png'), 'PNG', 0, 20, pageW, imgH);
    pdf.save('smart-land-to-home-project.pdf');
  };
  document.getElementById('btnSaveProject').onclick = ()=>{
    if(!state.roomPlan){ alert('Complete the Land Calculator first.'); return; }
    const name = prompt('Project name?', `Project ${state.savedProjects.length+1}`);
    if(!name) return;
    state.savedProjects.push({
      name, savedAt: Date.now(), land: state.land, req: state.requirements,
      floors: state.floorPlanCalc.recommendedFloors,
      rooms: state.roomPlan.floors.reduce((a,f)=>a+f.rooms.length,0),
      designs: Object.keys(state.selectedDesigns).length,
      selectedDesigns: state.selectedDesigns,
    });
    saveJSON('sl2h_projects', state.savedProjects);
    renderDashboard();
    alert('Project saved.');
  };
});

function fillExportSchedule(){
  const wrap = document.getElementById('exportScheduleTable');
  if(!wrap) return;
  let totalArea=0;
  const rows = state.roomPlan.floors.flatMap(fl=> fl.rooms.map(r=>{ totalArea+=r.area; return `<tr><td>${esc(fl.name)}</td><td>${esc(r.name)}</td><td class="num">${r.length} ft</td><td class="num">${r.width} ft</td><td class="num">${r.area} sq ft</td></tr>`; })).join('');
  wrap.innerHTML = `<table class="schedule"><thead><tr><th>Floor</th><th>Room</th><th>Length</th><th>Width</th><th>Area</th></tr></thead><tbody>${rows}</tbody>
  <tfoot><tr><td colspan="4" style="font-weight:700;">Total</td><td class="num" style="font-weight:700;">${totalArea} sq ft</td></tr></tfoot></table>`;
}

/* ------------------------- 11. AI ASSISTANT (rule-based) ------------------------- */

function assistantReply(text){
  const q = text.toLowerCase();
  if(!state.roomPlan) return "Enter your land size and requirements in the Land Calculator first — then I can recommend layouts.";

  if(/best.*(living room|design)/.test(q) || /which.*best/.test(q)){
    return `For your ${state.land.length}×${state.land.width} ft plot, "Open Plan" or "Spacious Layout" living room designs tend to fit best — they leave more walking space in a mid-size footprint. Open the Living Room design library and try designs 05 or 09.`;
  }
  if(/modern/.test(q)){
    return `Here's a tip: the "Modern" variant (Design 01) in each room category uses cleaner furniture placement with a feature TV/counter wall. Check the Design Library and filter by style = Modern.`;
  }
  if(/privacy/.test(q)){
    return `For more privacy, place bedrooms on upper floors away from the living/dining area, and avoid door placements that face directly into bedrooms. I'd suggest reviewing the Room Planner — bedrooms are currently placed on: ${state.roomPlan.floors.filter(f=>f.rooms.some(r=>r.type==='bedroom')).map(f=>f.name).join(', ')}.`;
  }
  if(/add.*(bedroom|bathroom)/.test(q)){
    const type = /bathroom/.test(q) ? 'bathroom' : 'bedroom';
    return `To add another ${type}, go to Land Calculator and increase the "${type==='bedroom'?'Bedrooms':'Bathrooms'} Required" field, then recalculate. I'll re-distribute rooms across your recommended floors automatically.`;
  }
  if(/bigger|larger|increase|enlarge/.test(q)){
    return `Room sizes are governed by the configured minimum (${state.settings.minRoomLen}×${state.settings.minRoomWid} ft). To make a specific room bigger, open Custom Designer, select the room, and adjust its Length/Width — I'll validate it still fits inside your buildable area.`;
  }
  if(/move.*(bathroom|kitchen|bedroom)/.test(q)){
    return `You can reposition rooms floor-by-floor in the Room Planner tabs, or fine-tune door/window placement for any single room in Custom Designer.`;
  }
  if(/space.saving|compact/.test(q)){
    return `Try the "Space-Saving" / "Smart Space Optimized" style variants — they're available across every room category in the Design Library, tuned for tighter footprints.`;
  }
  return `Here's what I can help with: recommending a design style, suggesting where to add a room, or explaining how to resize/move something. Try: "Give me a luxury layout" or "I need more privacy."`;
}

document.addEventListener('DOMContentLoaded', ()=>{
  const form = document.getElementById('chatForm');
  const win = document.getElementById('chatWindow');
  function pushMsg(role,text){
    const d = document.createElement('div');
    d.className = 'chat-msg '+role;
    d.textContent = text;
    win.appendChild(d);
    win.scrollTop = win.scrollHeight;
  }
  pushMsg('bot', "Hi! I'm your design assistant. Ask me things like \"which living room is best\" or \"I need more privacy.\"");
  form.onsubmit = e=>{
    e.preventDefault();
    const input = document.getElementById('chatInput');
    const text = input.value.trim();
    if(!text) return;
    pushMsg('user', text);
    input.value='';
    setTimeout(()=> pushMsg('bot', assistantReply(text)), 250);
  };
  document.querySelectorAll('.chat-suggestions button').forEach(b=>{
    b.onclick = ()=>{ document.getElementById('chatInput').value = b.textContent; form.requestSubmit(); };
  });
});

/* ------------------------- SETTINGS ------------------------- */

function fillSettingsForm(){
  const s = state.settings;
  document.getElementById('setMinLen').value = s.minRoomLen;
  document.getElementById('setMinWid').value = s.minRoomWid;
  document.getElementById('setWall').value = s.wallThickness;
  document.getElementById('setDoor').value = s.doorWidth;
  document.getElementById('setWindow').value = s.windowWidth;
  document.getElementById('setFront').value = s.setbackFront;
  document.getElementById('setRear').value = s.setbackRear;
  document.getElementById('setLeft').value = s.setbackLeft;
  document.getElementById('setRight').value = s.setbackRight;
  document.getElementById('setFurnScale').value = s.furnitureScale;
  document.getElementById('setFloorHeight').value = s.floorHeight;
}

document.addEventListener('DOMContentLoaded', ()=>{
  document.getElementById('btnSaveSettings').onclick = ()=>{
    state.settings = {
      minRoomLen: +document.getElementById('setMinLen').value || DEFAULT_SETTINGS.minRoomLen,
      minRoomWid: +document.getElementById('setMinWid').value || DEFAULT_SETTINGS.minRoomWid,
      wallThickness: +document.getElementById('setWall').value || DEFAULT_SETTINGS.wallThickness,
      doorWidth: +document.getElementById('setDoor').value || DEFAULT_SETTINGS.doorWidth,
      windowWidth: +document.getElementById('setWindow').value || DEFAULT_SETTINGS.windowWidth,
      setbackFront: +document.getElementById('setFront').value || 0,
      setbackRear: +document.getElementById('setRear').value || 0,
      setbackLeft: +document.getElementById('setLeft').value || 0,
      setbackRight: +document.getElementById('setRight').value || 0,
      furnitureScale: +document.getElementById('setFurnScale').value || 100,
      floorHeight: +document.getElementById('setFloorHeight').value || DEFAULT_SETTINGS.floorHeight,
    };
    saveJSON('sl2h_settings', state.settings);
    document.getElementById('settingsSavedMsg').textContent = 'Saved ✓';
    setTimeout(()=> document.getElementById('settingsSavedMsg').textContent='', 1800);
    if(state.land) computeLandAnalysis();
  };
});

/* ------------------------- 12. INIT ------------------------- */

document.addEventListener('DOMContentLoaded', ()=>{
  document.querySelectorAll('.nav-btn').forEach(btn=>{
    btn.addEventListener('click', ()=> switchView(btn.dataset.view, {room: btn.dataset.room}));
  });
  document.querySelectorAll('[data-goto]').forEach(btn=>{
    btn.addEventListener('click', ()=> switchView(btn.dataset.goto));
  });
  document.getElementById('unitSelect').onchange = e=>{
    state.unit = e.target.value;
    document.querySelectorAll('.unitLabel').forEach(l=> l.textContent = state.unit);
    if(state.land) computeLandAnalysis();
  };
  document.getElementById('btnNewProject').onclick = ()=>{
    if(confirm('Start a new project? Unsaved selections will be cleared.')){
      state.selectedDesigns = {}; state.customRooms = {}; state.compareSet=[];
      document.getElementById('landForm').reset();
      switchView('land');
    }
  };
  document.getElementById('landForm').addEventListener('input', debounce(computeLandAnalysis, 200));

  fillSettingsForm();
  computeLandAnalysis();
  renderDashboard();
});

function debounce(fn, ms){ let t; return (...a)=>{ clearTimeout(t); t=setTimeout(()=>fn(...a), ms); }; }