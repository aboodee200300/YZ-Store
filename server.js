require('dotenv').config();
const express=require('express');
const fs=require('fs'); const path=require('path'); const crypto=require('crypto');
const jwt=require('jsonwebtoken'); const helmet=require('helmet'); const rateLimit=require('express-rate-limit');
const app=express();
const PORT=process.env.PORT||3000;
const DB=path.join(__dirname,'data','db.json');
const SECRET=process.env.JWT_SECRET||'dev-only-change-me';
const money=n=>Number(n).toFixed(2);
function load(){return JSON.parse(fs.readFileSync(DB,'utf8'));}
function save(db){const tmp=DB+'.tmp';fs.writeFileSync(tmp,JSON.stringify(db,null,2));fs.renameSync(tmp,DB);}
function id(){return crypto.randomUUID();}
function auth(req,res,next){try{const h=req.headers.authorization||'';req.user=jwt.verify(h.replace('Bearer ',''),SECRET);next();}catch(e){res.status(401).json({error:'Unauthorized'});}}
app.use(helmet({contentSecurityPolicy:false}));
app.use(rateLimit({windowMs:15*60*1000,max:400,standardHeaders:true,legacyHeaders:false}));
app.use(express.json({limit:'1mb'})); app.use(express.static(path.join(__dirname,'public')));
app.get('/api/products',(req,res)=>{const db=load();res.json(db.products.filter(p=>p.active));});
app.get('/api/products/:id',(req,res)=>{const p=load().products.find(x=>x.id===req.params.id&&x.active);if(!p)return res.status(404).json({error:'Product not found'});res.json(p);});
app.post('/api/admin/login',(req,res)=>{const {email,password}=req.body||{};if(email===process.env.ADMIN_EMAIL&&password===process.env.ADMIN_PASSWORD){return res.json({token:jwt.sign({role:'admin',email},SECRET,{expiresIn:'12h'})});}res.status(401).json({error:'Invalid login'});});
app.get('/api/admin/products',auth,(req,res)=>res.json(load().products));
app.post('/api/admin/products',auth,(req,res)=>{const {name,category,price,description,image='🎮'}=req.body||{};if(!name||!category||!(Number(price)>0))return res.status(400).json({error:'Invalid product'});const db=load();const p={id:id(),name,category,price:Number(price),description:description||'',image,active:true};db.products.push(p);save(db);res.json(p);});
app.patch('/api/admin/products/:id',auth,(req,res)=>{const db=load();const p=db.products.find(x=>x.id===req.params.id);if(!p)return res.status(404).json({error:'Not found'});Object.assign(p,req.body);if(p.price!=null)p.price=Number(p.price);save(db);res.json(p);});
app.delete('/api/admin/products/:id',auth,(req,res)=>{const db=load();const p=db.products.find(x=>x.id===req.params.id);if(!p)return res.status(404).json({error:'Not found'});p.active=false;save(db);res.json({ok:true});});
app.get('/api/admin/inventory',auth,(req,res)=>{const db=load();res.json(db.codes.map(c=>({...c,code: c.code.replace(/.(?=.{4})/g,'•')})));});
app.post('/api/admin/inventory',auth,(req,res)=>{const {productId,codes}=req.body||{};if(!productId||!Array.isArray(codes))return res.status(400).json({error:'productId and codes[] required'});const db=load();if(!db.products.some(p=>p.id===productId))return res.status(400).json({error:'Product not found'});const added=[];for(const raw of codes){const code=String(raw).trim();if(code&&!db.codes.some(c=>c.code===code)){const c={id:id(),productId,code,status:'available',orderId:null};db.codes.push(c);added.push(c.id);}}save(db);res.json({added:added.length});});
app.get('/api/admin/orders',auth,(req,res)=>{const db=load();res.json(db.orders.slice().reverse());});
app.post('/api/orders',(req,res)=>{const {items,email}=req.body||{};if(!Array.isArray(items)||!items.length||!/^\S+@\S+\.\S+$/.test(String(email||'')))return res.status(400).json({error:'Email and items are required'});const db=load();let total=0;const clean=[];for(const i of items){const p=db.products.find(x=>x.id===i.productId&&x.active);const qty=Math.max(1,Math.min(10,Number(i.qty)||1));if(!p)return res.status(400).json({error:'Invalid product'});const available=db.codes.filter(c=>c.productId===p.id&&c.status==='available').length;if(available<qty)return res.status(409).json({error:`Not enough stock for ${p.name}`});total+=p.price*qty;clean.push({productId:p.id,name:p.name,qty,unitPrice:p.price});}const order={id:'YZ-'+Date.now().toString(36).toUpperCase(),email:String(email).toLowerCase(),currency:'USD',items:clean,total:Number(money(total)),status:'pending',createdAt:new Date().toISOString(),codes:[]};db.orders.push(order);save(db);res.json({orderId:order.id,total:order.total,currency:'USD',paymentMode:process.env.PAYMENT_MODE||'mock'});});
function fulfill(orderId){const db=load();const o=db.orders.find(x=>x.id===orderId);if(!o||o.status==='paid')return o;for(const item of o.items){let need=item.qty;for(const c of db.codes.filter(x=>x.productId===item.productId&&x.status==='available')){if(!need)break;c.status='sold';c.orderId=o.id;o.codes.push({productId:item.productId,code:c.code});need--;}}o.status='paid';o.paidAt=new Date().toISOString();save(db);return o;}
app.post('/api/pay/mock/:orderId',(req,res)=>{if((process.env.PAYMENT_MODE||'mock')!=='mock')return res.status(404).end();const o=fulfill(req.params.orderId);if(!o)return res.status(404).json({error:'Order not found'});res.json({ok:true,orderId:o.id});});
app.get('/api/orders/:id',(req,res)=>{const o=load().orders.find(x=>x.id===req.params.id);if(!o)return res.status(404).json({error:'Not found'});res.json({id:o.id,email:o.email,currency:o.currency,total:o.total,status:o.status,items:o.items,codes:o.status==='paid'?o.codes:[],createdAt:o.createdAt});});
app.get('/api/paymob/config',(req,res)=>res.json({enabled:(process.env.PAYMENT_MODE||'mock')==='paymob'}));
app.post('/api/paymob/callback',(req,res)=>{ // Keep webhook endpoint ready; verify HMAC in production using Paymob dashboard secret.
  const {orderId,success}=req.body||{}; if(success&&orderId)fulfill(orderId); res.json({received:true});
});
app.use((req,res)=>res.sendFile(path.join(__dirname,'public','index.html')));
app.listen(PORT,()=>console.log(`YZ Store running on http://localhost:${PORT}`));
