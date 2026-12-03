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
    return `<section class="dz-home-hero"><div class="dz-home-copy"><span class="dz-kicker">A WORLD OF IDEAS · MADE BY DARZ</span><h1>SO SMOOTH<br><span>YOU CAN SEE<br>THE STARZ.</span></h1><p>One Australian brand. Different worlds of design. Discover what DarZ is creating.</p><a class="btn" href="/wear">Explore DarZ Wear ↗</a></div><div class="dz-orbit" aria-hidden="true"><span>D</span><i>✦</i><b>Z</b></div></section>
    <section class="dz-divisions"><div class="dz-section-head"><span class="dz-kicker">THE DARZ UNIVERSE</span><h2>One name. Six directions.</h2><p>We're starting with DarZ Wear and building towards a wider range of products and ideas.</p></div><div class="dz-division-grid">${divisions.map((d,i)=>`<a class="dz-division-card ${d.live?'is-live':''}" href="${d.live?'/wear':'/'+d.slug}"><span class="dz-division-no">0${i+1} / DIVISION</span><h3>${d.name}</h3><p>${d.desc}</p><span class="dz-status">${d.status} ↗</span></a>`).join("")}</div></section>
`;
  }

  function divisionPage(slug) {
    const d = division(slug);
    return `<section class="page-shell"><div class="page-head"><div class="eyebrow">The DarZ universe / ${d.name}</div><h1>${d.name.replace(" ","<br>")}</h1><p>${d.desc}</p><span class="concept-label">${d.status}</span></div><div class="container dz-division-detail"><div><span class="dz-kicker">${d.kind}</span><h2>${d.live?"The first chapter.":"A new direction is taking shape."}</h2><p>${d.live?"Explore the first DarZ Wear collection.":"This division is part of the DarZ plan. Products and launch details will be shared when they're ready."}</p>${d.live?'<a class="btn" href="/wear">Explore the collection ↗</a>':''}</div><div class="dz-type-list"><span class="dz-kicker">IDEAS IN THIS DIVISION</span>${d.types.map(t=>`<div>${esc(t)}</div>`).join("")}</div></div></section>`;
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