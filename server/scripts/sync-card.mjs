// Fetch the exact reviewed upstream card at build time and verify its Git blob hash.
import {createHash} from 'node:crypto';
import {mkdirSync,writeFileSync} from 'node:fs';
import * as mdi from '@mdi/js';
const ref='53670accd59d27fc148e1a94458c09143368e29c',expected='662b7fe5894fee8d0cca4945feb3ededa2871493';
const url='https://raw.githubusercontent.com/Tasumin/family-locator/'+ref+'/custom_components/family_locator/frontend/family-locator.js';
const response=await fetch(url,{signal:AbortSignal.timeout(30000)});
if(!response.ok)throw Error('Cannot download pinned dashboard: '+response.status);
const bytes=Buffer.from(await response.arrayBuffer());
const hash=createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex');
if(hash!==expected)throw Error('Dashboard asset hash mismatch');
mkdirSync(new URL('../public/card/',import.meta.url),{recursive:true});
writeFileSync(new URL('../public/card/family-locator.js',import.meta.url),bytes);
const icons=Object.fromEntries(Object.entries(mdi).filter(([k,v])=>k.startsWith('mdi')&&typeof v==='string'));
const implementation=`(() => {
const paths=${JSON.stringify(icons)};
if(customElements.get('ha-icon'))return;
customElements.define('ha-icon',class extends HTMLElement{
 static get observedAttributes(){return ['icon']}
 connectedCallback(){this.draw()} attributeChangedCallback(){if(this.isConnected)this.draw()}
 draw(){const name=(this.getAttribute('icon')||'').replace(/^mdi:/,'').split('-').map(s=>s.charAt(0).toUpperCase()+s.slice(1)).join('');const path=paths['mdi'+name]||paths.mdiMapMarker;
 const root=this.shadowRoot||this.attachShadow({mode:'open'});root.replaceChildren();const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.setAttribute('viewBox','0 0 24 24');svg.style.cssText='width:var(--mdc-icon-size,24px);height:var(--mdc-icon-size,24px);display:block;fill:currentColor';const p=document.createElementNS(svg.namespaceURI,'path');p.setAttribute('d',path||'');svg.append(p);root.append(svg);this.style.display='inline-flex';this.style.verticalAlign='middle'}
});
})();`;
writeFileSync(new URL('../public/card/icons.js',import.meta.url),implementation);
