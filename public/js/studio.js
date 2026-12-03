(() => {
  const divisions = [
    {slug:"wear",name:"DarZ Wear",kind:"Clothing",desc:"Clothing, apparel and the First Tracks collection.",status:"First launch",live:true,types:["T-shirt","Hoodie","Jacket","Cap","Other clothing"]},
    {slug:"scents",name:"DarZ Scents",kind:"Fragrance",desc:"Fragrances, bottles, labels and packaging.",status:"Coming soon",types:["Fragrance bottle","Bottle label","Box and packaging","Other scent product"]},
    {slug:"mini",name:"DarZ Mini",kind:"Toys & mini products",desc:"Small-scale creations, toys, collectibles and mini products.",status:"Coming soon",types:["Toy","Mini vehicle","Collectible","Packaging"]},
    {slug:"gear",name:"DarZ Gear",kind:"Accessories",desc:"Keyrings, everyday accessories and useful extras.",status:"Coming soon",types:["Keyring","Bag","Accessory","Packaging"]},
    {slug:"mech",name:"DarZ Mech",kind:"Mechanical products",desc:"Mechanical ideas, components and practical equipment.",status:"Coming soon",types:["Component","Tool","Mechanical concept","Other product"]},
    {slug:"carz",name:"DarZ CarZ",kind:"Vehicles",desc:"Complete vehicle concepts designed from a blank canvas.",status:"Future division",types:["4x4","Ute","SUV","Sports car","Other vehicle"]}
  ];
  const KEY = "darz-studio-drafts-v1";
  let canvas, ctx, drawing = false, last = null, colour = "#20252b", width = 5;
  const esc = s => String(s).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const read = () => { try { return JSON.parse(localStorage.getItem(KEY) || "[]"); } catch { return []; } };
  const write = list => localStorage.setItem(KEY, JSON.stringify(list));
  const division = slug => divisions.find(d => d.slug === slug) || divisions[0];

  function home() {
    return `<section class="dz-home-hero">
      <div class="dz-hero-grid" aria-hidden="true"></div>
      <div class="dz-home-copy">
        <span class="dz-kicker">INTRODUCING DARZ · CHAPTER ONE</span>
        <h1>THE NEXT<br>CHAPTER<br><span>STARTS HERE.</span></h1>
        <p>One brand. Six directions. A growing collection of things made to be part of the journey — starting with DarZ Wear.</p>
        <div class="dz-hero-actions"><a class="btn" href="/wear">Discover DarZ Wear <span>↗</span></a><a class="btn btn-dark" href="#darz-divisions">Explore the brand</a></div>
        <span class="dz-hero-slogan">SO SMOOTH YOU CAN SEE THE STARZ.</span>
      </div>
      <div class="dz-orbit" aria-hidden="true"><span>D</span><i>✦</i><b>Z</b><small>EST. IN MOTION</small></div>
      <div class="dz-hero-bottom"><span>01 — WEAR FIRST</span><span>BUILT AROUND IDEAS</span><span>THE DARZ UNIVERSE</span></div>
    </section>
    <section class="dz-intro-band">
      <div><span class="dz-kicker">A BRAND WITH ROOM TO MOVE</span><h2>More than one thing.<br>One unmistakable name.</h2></div>
      <p>DarZ is a home for ideas across clothing, fragrance, mini creations, accessories, mechanical products and — one day — vehicles. We're building it one chapter at a time, starting with the things we can bring to life first.</p>
    </section>
    <section class="dz-wear-feature">
      <div class="dz-wear-art" aria-hidden="true"><div class="dz-wear-art-frame"><span>DARZ</span><b>WEAR</b><i>COLLECTION 001</i><em>✦</em></div></div>
      <div class="dz-wear-copy"><span class="dz-kicker">THE FIRST CHAPTER · COLLECTION 001</span><h2>Wear the<br><span>journey.</span></h2><p>DarZ starts with Wear. Explore the first collection, find your style and be part of the brand from the beginning.</p><a class="btn" href="/wear">Explore the collection <span>↗</span></a><small>Products and availability are shown on the DarZ Wear page.</small></div>
    </section>
    <section class="dz-divisions" id="darz-divisions">
      <div class="dz-section-head"><span class="dz-kicker">THE DARZ UNIVERSE</span><h2>Six divisions.<br>One direction.</h2><p>Each division has its own purpose. We're following a clear launch order and growing at a pace we can stand behind.</p></div>
      <div class="dz-division-grid">${divisions.map((d,i)=>`<a class="dz-division-card ${d.live?'is-live':''}" href="/${d.slug}">
        <span class="dz-division-no">0${i+1} / ${d.live?'NOW':'UP NEXT'}</span><h3>${d.name}</h3><p>${d.desc}</p><span class="dz-status">${d.live?'Explore the collection ↗':d.status+' ↗'}</span>
      </a>`).join("")}</div>
    </section>
    <section class="dz-latest-slot"></section>
    <section class="dz-roadmap"><div class="dz-roadmap-head"><span class="dz-kicker">THE PLAN</span><h2>One step at a time.</h2><p>We have a big vision. The launch plan keeps the focus on making each chapter count.</p></div>
      <ol class="dz-roadmap-list">${divisions.map((d,i)=>`<li class="${d.live?'current':''}"><span class="dz-roadmap-no">0${i+1}</span><div><b>${d.name}</b><small>${d.live?'First launch':i===1?'Next announcement':i===5?'Long-term ambition':'Planned chapter'}</small></div><span class="dz-roadmap-state">${d.live?'STARTING HERE':d.status.toUpperCase()}</span></li>`).join("")}</ol>
    </section>
    <section class="dz-studio-band"><div><span class="dz-kicker">FOLLOW THE JOURNEY</span><h2>Be part of what comes next.</h2><p>Questions, ideas or interested in DarZ? We'd love to hear from you.</p></div><a class="btn" href="/contact">Get in touch <span>↗</span></a></section>`;
  }

  function divisionPage(slug) {
    const d = division(slug);
    const number = divisions.findIndex(x => x.slug === slug) + 1;
    const details = {
      wear: {headline:"The first chapter.",copy:"DarZ begins with Wear. Explore the collection and discover the look and feel of the brand.",cta:'<a class="btn" href="/wear">Shop DarZ Wear <span>↗</span></a>'},
      scents: {headline:"A new signature is taking shape.",copy:"DarZ Scents is the next planned announcement — an exploration of fragrance, bottles, labels and packaging. Details will be shared when the first range is ready.",cta:'<a class="btn btn-ink" href="/contact?subject=DarZ%20Scents">Ask about DarZ Scents <span>↗</span></a>'},
      mini: {headline:"Small things. Big character.",copy:"DarZ Mini will explore toys, mini creations and collectibles. This chapter is planned for after the Scents announcement.",cta:""},
      gear: {headline:"Useful extras. DarZ identity.",copy:"DarZ Gear is planned for keyrings and everyday accessories — practical little pieces with the DarZ look.",cta:""},
      mech: {headline:"Ideas with moving parts.",copy:"DarZ Mech is a future space for mechanical products, components and practical equipment. We'll share more as ideas become real products.",cta:""},
      carz: {headline:"The long-term ambition.",copy:"DarZ CarZ is the long-term vehicle direction. For now, our focus is on building the brand through smaller product chapters first.",cta:""}
    }[slug] || {headline:"A new direction is taking shape.",copy:d.desc,cta:""};
    return `<section class="dz-division-hero dz-division-${esc(slug)}"><div class="dz-division-hero-inner"><span class="dz-kicker">DARZ UNIVERSE / DIVISION 0${number}</span><h1>${d.name.replace(" ","<br>")}</h1><p>${d.desc}</p><span class="dz-division-pill">${d.live?'FIRST LAUNCH':d.status.toUpperCase()}</span></div><div class="dz-division-monogram" aria-hidden="true">D<span>&</span>Z</div></section>
    <section class="page-shell"><div class="container dz-division-detail"><div><span class="dz-kicker">${d.kind} · CHAPTER 0${number}</span><h2>${details.headline}</h2><p>${details.copy}</p>${details.cta}</div><div class="dz-type-list"><span class="dz-kicker">THE IDEAS</span>${d.types.map((t,i)=>`<div><span>0${i+1}</span>${esc(t)}</div>`).join("")}</div></div></section>
    <section class="dz-division-footer"><span class="dz-kicker">THE DARZ JOURNEY</span><p>One step at a time. One brand all the way.</p><a href="/">Back to the DarZ universe ↗</a></section>`;
  }

  function page() {
    return `<section class="page-shell dz-studio"><div class="page-head"><div class="eyebrow">DarZ / Create something new</div><h1>Design<br>Studio.</h1><p>Start with a blank canvas. Choose a DarZ division, sketch your idea, save it and export an image. Your drafts are saved in this browser.</p></div>
    <div class="dz-studio-layout"><aside class="dz-tools"><label for="dz-division">Division</label><select id="dz-division">${divisions.map(d=>`<option value="${d.slug}">${d.name}</option>`).join("")}</select><label for="dz-type">What are you designing?</label><select id="dz-type"></select><label for="dz-name">Design name</label><input id="dz-name" maxlength="60" value="My new DarZ design"><label for="dz-colour">Pen colour</label><input id="dz-colour" type="color" value="#20252b"><label for="dz-width">Pen thickness</label><input id="dz-width" type="range" min="1" max="30" value="5"><div class="dz-tool-buttons"><button class="btn" id="dz-save">Save draft</button><button class="btn btn-ink" id="dz-export">Export PNG</button><button class="btn btn-ink" id="dz-clear">Clear canvas</button></div><p class="dz-small" id="dz-message" role="status">Your work is saved only in this browser until you export it.</p></aside>
    <div class="dz-canvas-area"><div class="dz-canvas-heading"><strong id="dz-canvas-title">New design</strong><span>BLANK CANVAS · DRAW WITH MOUSE OR TOUCH</span></div><canvas id="dz-canvas" width="1000" height="650" aria-label="Design drawing canvas"></canvas><div class="dz-canvas-foot">Tip: use your finger, mouse or trackpad to draw. Export your design as a PNG image.</div></div></div>
    <section class="dz-saved"><div class="dz-section-head"><span class="dz-kicker">YOUR WORKSPACE</span><h2>Saved drafts.</h2></div><div id="dz-drafts" class="dz-drafts"></div></section></section>`;
  }

  function wire() {
    canvas = document.querySelector("#dz-canvas");
    if (!canvas) return;
    ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff"; ctx.fillRect(0,0,canvas.width,canvas.height);
    const divisionSelect = document.querySelector("#dz-division");
    const typeSelect = document.querySelector("#dz-type");
    const nameInput = document.querySelector("#dz-name");
    const message = document.querySelector("#dz-message");
    const refreshTypes = () => {
      const d = division(divisionSelect.value);
      typeSelect.innerHTML = d.types.map(t=>`<option>${esc(t)}</option>`).join("");
      document.querySelector("#dz-canvas-title").textContent = nameInput.value || "New design";
    };
    divisionSelect.addEventListener("change",refreshTypes);
    nameInput.addEventListener("input",()=>document.querySelector("#dz-canvas-title").textContent=nameInput.value||"New design");
    document.querySelector("#dz-colour").addEventListener("input",e=>colour=e.target.value);
    document.querySelector("#dz-width").addEventListener("input",e=>width=Number(e.target.value));
    const point = e => { const r=canvas.getBoundingClientRect(); return {x:(e.clientX-r.left)*canvas.width/r.width,y:(e.clientY-r.top)*canvas.height/r.height}; };
    canvas.addEventListener("pointerdown",e=>{drawing=true;last=point(e);canvas.setPointerCapture(e.pointerId);ctx.beginPath();ctx.arc(last.x,last.y,width/2,0,Math.PI*2);ctx.fillStyle=colour;ctx.fill();});
    canvas.addEventListener("pointermove",e=>{if(!drawing)return;const p=point(e);ctx.beginPath();ctx.moveTo(last.x,last.y);ctx.lineTo(p.x,p.y);ctx.strokeStyle=colour;ctx.lineWidth=width;ctx.lineCap="round";ctx.lineJoin="round";ctx.stroke();last=p;});
    const stop=()=>{drawing=false;last=null;}; canvas.addEventListener("pointerup",stop);canvas.addEventListener("pointercancel",stop);canvas.addEventListener("pointerleave",e=>{if(e.buttons===0)stop();});
    document.querySelector("#dz-clear").addEventListener("click",()=>{ctx.fillStyle="#fff";ctx.fillRect(0,0,canvas.width,canvas.height);message.textContent="Canvas cleared.";});
    document.querySelector("#dz-export").addEventListener("click",()=>{const a=document.createElement("a");a.download=(nameInput.value.trim()||"darz-design").replace(/[^a-z0-9-_]+/gi,"-")+".png";a.href=canvas.toDataURL("image/png");a.click();message.textContent="PNG export started.";});
    document.querySelector("#dz-save").addEventListener("click",()=>{const list=read();const draft={id:Date.now(),name:nameInput.value.trim()||"Untitled design",division:divisionSelect.value,type:typeSelect.value,created:new Date().toLocaleString(),image:canvas.toDataURL("image/png")};list.unshift(draft);write(list.slice(0,30));message.textContent="Draft saved in this browser.";renderDrafts();});
    function renderDrafts(){const el=document.querySelector("#dz-drafts"),list=read();el.innerHTML=list.length?list.map(d=>`<article class="dz-draft"><img src="${d.image}" alt="Preview of ${esc(d.name)}"><div><b>${esc(d.name)}</b><p>${esc(division(d.division).name)} · ${esc(d.type)}</p><small>${esc(d.created)}</small><div class="dz-draft-actions"><button data-load="${d.id}">Open</button><button data-delete="${d.id}">Delete</button></div></div></article>`).join(""):'<p class="empty">No saved drafts yet. Create something and save it here.</p>';el.querySelectorAll("[data-load]").forEach(b=>b.addEventListener("click",()=>{const d=read().find(x=>x.id===Number(b.dataset.load));if(!d)return;const img=new Image();img.onload=()=>{ctx.clearRect(0,0,canvas.width,canvas.height);ctx.drawImage(img,0,0,canvas.width,canvas.height);};img.src=d.image;divisionSelect.value=d.division;refreshTypes();typeSelect.value=d.type;nameInput.value=d.name;document.querySelector("#dz-canvas-title").textContent=d.name;message.textContent="Draft opened.";window.scrollTo({top:document.querySelector(".dz-studio-layout").offsetTop-100,behavior:"smooth"});}));el.querySelectorAll("[data-delete]").forEach(b=>b.addEventListener("click",()=>{write(read().filter(x=>x.id!==Number(b.dataset.delete)));renderDrafts();}));}
    refreshTypes();renderDrafts();
  }
  window.DarZStudio={home,divisionPage,page,wire,divisions};
})();