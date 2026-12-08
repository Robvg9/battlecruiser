"use strict";
// Use the exact cache key consumed by the browser; no synthetic query for CSS.
function exactReleaseStylesheet(html,sw,version){
 if(!/^\d+\.\d+\.\d+$/.test(String(version)))throw Error("Invalid release version");
 const links=[...String(html).matchAll(/<link\b[^>]*>/gi)].filter(m=>/\brel=["']stylesheet["']/i.test(m[0])).map(m=>m[0].match(/\bhref=["']([^"']+)["']/i)?.[1]).filter(s=>s&&/^(?:\.\/)?style\.css(?:\?|$)/.test(s));
 const exact="style.css?v="+version;
 if(links.length!==1||links[0]!==exact)throw Error("Release CSS href does not match "+exact);
 if(!String(sw).includes('"./'+exact+'"')&&!String(sw).includes("'./"+exact+"'"))throw Error("Service Worker lacks exact stylesheet cache key");
 return exact;
}
module.exports={exactReleaseStylesheet};
