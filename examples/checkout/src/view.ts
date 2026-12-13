import type { Status } from './service.js';

const journal = `<svg viewBox="0 0 100 115" width="85" height="98" role="img" aria-label="Glacier blue field journal with an alpine cover">
  <rect width="100" height="115" rx="8" fill="#e3f4f9"/>
  <g transform="translate(16 17) skewY(-8)">
    <rect x="2" width="66" height="89" rx="5" fill="#143a54"/>
    <path d="M7 6H67V86H7C1 86 1 78 7 77Z" fill="#fffefa"/>
    <path d="M6 81H65M6 83H65" stroke="#94c4d8"/>
    <path d="M6 0H65V78H7Q2 78 2 83V6Q2 0 6 0" fill="#84c8e7"/>
    <circle cx="45" cy="22" r="10" fill="#fffefa"/>
    <path d="M2 53L14 42 22 45 38 27 49 41 56 34 65 44V78H6L2 80" fill="#fffefa"/>
    <path d="M2 55L14 47 18 53 31 41 26 51 39 36 48 47 60 42 65 45V78H6L2 80" fill="#3678a3"/>
    <path d="M2 62L26 54 42 63 53 55 65 50V78H6L2 81" fill="#143a54"/>
    <path d="M9 1V77" stroke="#163c55" opacity=".35"/>
    <path d="M49 83V97L53 93 57 97V83" fill="#d87137"/>
  </g>
</svg>`;

const css = `
*{box-sizing:border-box}body{margin:0;background:#e3f4f9;color:#102c46;font:1rem/1.5 'Segoe UI',system-ui,sans-serif}
main{max-width:32rem;margin:clamp(1rem,8vh,6rem) auto;padding:0 1rem 2rem}
header,.item,.total{display:flex;align-items:center;justify-content:space-between;gap:.85rem}
header{margin:0 .35rem 1.3rem}header strong{font:700 1.6rem/1.1 Georgia,serif;letter-spacing:-.04em}
small{font-size:.84rem;color:#456276}article{background:white;padding:clamp(1.15rem,6vw,2.25rem);border-radius:.85rem .85rem 0 0}
article:after{content:"";display:block;background:radial-gradient(circle at bottom,#e3f4f9 5px,transparent 5.5px) 0 0 / 15px 8px;height:8px;position:relative;top:clamp(1.15rem,6vw,2.25rem);margin:0 calc(-1 * clamp(1.15rem,6vw,2.25rem))}
h1{font-size:clamp(1.5rem,6vw,2.1rem);line-height:1.15;letter-spacing:-.04em;margin:0}
p{color:#456276;margin:.6rem 0 0;max-width:34ch}.pending{color:#895003}.confirmed{color:#116349}
.item{margin:1.8rem 0 1rem;padding-top:1.5rem;border-top:1px solid #d7e8ef}
.item div{flex:1}.item svg{flex:none;width:clamp(3.1rem,16vw,5.3rem);height:auto}
.item small{display:block}.total{border-top:1px dashed #a6bfcf;padding:1.1rem 0 .45rem;font-variant-numeric:tabular-nums}
form{margin-top:1.2rem}button{width:100%;background:#123e60;color:white;font:inherit;font-weight:650;border:none;border-radius:.5rem;padding:.9rem;cursor:pointer}
button:hover{background:#185781}button:focus-visible{outline:3px solid #3678a3;outline-offset:4px}
footer{margin-top:1.15rem;text-align:center} @media(max-width:24rem){.item{flex-wrap:wrap;font-size:.9rem}header{flex-wrap:wrap}}
`;

export function receipt(marker: string, status: Status | null) {
  const title =
    status === 'pending'
      ? 'Payment pending'
      : status === 'confirmed'
        ? 'Order confirmed'
        : 'Review your order';
  const message =
    status === 'pending'
      ? 'We’re waiting for confirmation. Please keep this receipt.'
      : status === 'confirmed'
        ? 'Thanks, your order is confirmed.'
        : 'Check your order before placing it.';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title} | Fjord Press</title><style>${css}</style></head>
<body><main><header><strong>Fjord Press</strong><small>Order #184</small></header>
<article><h1 class="${status ?? 'review'}">${title}</h1><p>${message}</p>
<div class="item">${journal}<div><strong>Field journal</strong><small>Glacier blue</small><small>Quantity 1</small></div><span>$24.00</span></div>
<div class="total"><strong>Total</strong><strong>USD $24.00</strong></div>
${status ? '' : `<form method="post" action="/checkout/${marker}"><button type="submit">Place test order</button></form>`}
</article><footer><small>Synthetic checkout. No money changes hands.</small></footer></main></body></html>`;
}
