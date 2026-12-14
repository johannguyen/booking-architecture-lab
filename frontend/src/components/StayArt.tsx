type Icon = 'home'|'search'|'filter'|'arrow'|'star'|'close'|'calendar'|'pin';
export function StayIcon({name}:{name:Icon}){
 const paths:Record<Icon,string>={
  home:'M3 11 12 4l9 7M5 10v10h14V10M10 20v-6h4v6',
  search:'M16 16l4 4M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0Z',
  filter:'M4 7h16M4 17h16m-11-3v6m6-16v6',
  arrow:'M4 12h15m-6-6 6 6-6 6',
  star:'m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-2.9-5.6 2.9 1.1-6.2L3 9.6l6.2-.9L12 3Z',
  close:'m6 6 12 12M6 18 18 6',
  calendar:'M5 6h14a2 2 0 0 1 2 2v11H3V8a2 2 0 0 1 2-2Zm2-3v6m10-6v6M3 12h18',
  pin:'M19 10c0 5-7 11-7 11S5 15 5 10a7 7 0 1 1 14 0Zm-5 0a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z',
 };
 return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]}/></svg>;
}

const palettes=[
  ['#134840','#e9c88d','#578c7c','#2b6655','#133e38','#9abcaa'],
  ['#bd6f55','#f4c985','#e4a178','#9e5e49','#6c463a','#e6b38d'],
  ['#34607a','#f7d8a1','#83a9b5','#487c8d','#1b4755','#adcdd0'],
  ['#627959','#ffe0ac','#a3ac76','#587353','#304f45','#c4c58a'],
  ['#775e80','#efc5a5','#b895a3','#705978','#493c59','#c7a6bb'],
];

export function Landscape({variant}:{variant:number}){
 const [sky,sun,far,mid,near,water]=palettes[Math.abs(variant)%palettes.length];
 return <svg className="landscape-art" viewBox="0 0 800 360" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
   <path fill={sky} d="M0 0h800v360H0z"/>
   <circle fill={sun} cx="565" cy="104" r="63"/>
   <path d="M0 239 122 149l100 60 163-100 117 84 96-36 202 108v95H0Z" fill={far}/>
   <path d="M0 259 123 217l108 22 161-55 61 39 48 8 74-21 118 16 107-44v178H0Z" fill={mid}/>
   <path d="M0 291c106-8 177-55 281-56 104-2 137 36 221 30 134-9 206-1 298 34v61H0Z" fill={water}/>
   <path d="M0 296c120-11 184-8 253 8l171 36 188-1 188-44v65H0Z" fill={near}/>
   <path d="M546 304h104m-39-15h103m-223 30h43" fill="none" stroke={sun} strokeOpacity=".6" strokeWidth="2" strokeLinecap="round"/>
   {variant%3===0?<g transform="translate(657 214)"><path d="M-39 48h88L5 0l-44 48Z" fill="#222f2d"/>
     <path d="M-27 48h63v34h-63z" fill="#d9a876"/><path d="M0 59h12v23H0z" fill="#293d32"/>
     <path d="M-19 57h11v10h-11zm43 0h9v10h-9z" fill="#fff1bc"/></g>
     :<g transform="translate(565 210)" fill={near}><path d="M0 69V21h22v48h9V5h28v64h8V30h23v39h9V19h20v50h9V9h31v60Z"/>
       <path d="M45 5V-12m98 21v-12" stroke={near} strokeWidth="2"/><path d="M7 32h7m23-12h14m-14 11h14m56 2h7m22-13h12m-12 11h12" stroke={sun} strokeWidth="3" opacity=".8"/></g>}
   <path d="m725 274 14-30 14 30h-11v20h-6v-20zm33-8 13-27 13 27h-10v18h-6v-18z" fill={near}/>
 </svg>;
}
