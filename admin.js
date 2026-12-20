const get=id=>document.getElementById(id);
let token='', state=null;
const status=message=>get('status').textContent=message;
async function api(url, options={}) {
  const response=await fetch(url,{...options,headers:{...options.headers,Authorization:'Bearer '+token}});
  const data=await response.json();
  if(!response.ok)throw new Error(data.error||'REQUEST_FAILED');
  return data;
}
function field(parent,title,object,key,type='text') {
  const label=document.createElement('label');
  label.textContent=title;
  const input=document.createElement(type==='textarea'?'textarea':'input');
  if(type!=='textarea') input.type=type;
  if(type==='number') {input.min='0';input.step='any';}
  input.value=object[key]??'';
  input.addEventListener('input',()=>{object[key]=type==='number'?Number(input.value):input.value;});
  label.append(input);
  parent.append(label);
  return input;
}
function media(parent,title,object,key,accept) {
  const input=field(parent,title,object,key);
  const label=document.createElement('label');
  label.textContent='Загрузить файл';
  const file=document.createElement('input');
  file.type='file';file.accept=accept;
  label.append(file);parent.append(label);
  file.addEventListener('change',async()=>{
    const chosen=file.files[0];if(!chosen)return;
    const editing=state;
    file.disabled=true;
    status('Загрузка…');
    try {
      const result=await api('/api/admin/upload',{method:'POST',headers:{'Content-Type':chosen.type},body:chosen});
      if(state!==editing)return;
      input.value=object[key]=result.url;
      status('Файл загружен. Сохрани изменения, чтобы показать его на сайте.');
    } catch(error) {if(state===editing) status('Ошибка загрузки. Допустимы JPG, PNG, WebP, MP4 и WebM. '+error.message);}
    finally {file.disabled=false;}
  });
}
function action(parent,label,callback) {
  const button=document.createElement('button');button.type='button';button.textContent=label;
  button.addEventListener('click',callback);parent.append(button);
}
function details(label) {
  const item=document.createElement('details'), summary=document.createElement('summary');
  summary.textContent=label;item.append(summary);return item;
}
const images='image/jpeg,image/png,image/webp',videos='video/mp4,video/webm';
const legalLabels={operator:'Наименование исполнителя',registration:'Регистрационные сведения',address:'Юридический адрес',email:'Электронная почта',contract:'Договор с рестораном',terms:'Пользовательское соглашение',privacy:'Политика обработки персональных данных',processing:'Условия обработки персональных данных'};
function render() {
  get('hero').replaceChildren();get('stories').replaceChildren();get('dishes').replaceChildren();get('legal').replaceChildren();
  state.legal ||= {};
  Object.entries(legalLabels).forEach(([key,label],index)=>{
    state.legal[key] ??= '';
    field(get('legal'),label,state.legal,key,index<4?'text':'textarea');
  });
  media(get('hero'),'Фоновое видео',state,'hero',videos);
  for(const [index,story] of state.events.entries()) {
    const box=details(story.title||'Новая сторис');
    for(const [key,label] of Object.entries({title:'Название',tag:'Метка',desc:'Описание',date:'Дата',time:'Время'}))field(box,label,story,key,key==='date'?'date':key==='desc'?'textarea':'text');
    story.media.forEach((slide,i)=>{
      const slideBox=document.createElement('fieldset');
      const caption=document.createElement('legend');caption.textContent='Слайд '+(i+1);slideBox.append(caption);
      const type=document.createElement('select');type.setAttribute('aria-label','Тип слайда');
      for(const [value,title] of [['image','Фото'],['video','Видео']])type.add(new Option(title,value));
      type.value=slide.type;
      type.addEventListener('change',()=>slide.type=type.value);
      slideBox.append(type);
      media(slideBox,'Файл слайда',slide,'src',images+','+videos);
      media(slideBox,'Обложка видео',slide,'poster',images);
      action(slideBox,'Убрать слайд',()=>{story.media.splice(i,1);render();});
      box.append(slideBox);
    });
    action(box,'Добавить слайд',()=>{story.media.push({type:'image',src:''});render();get('stories').children[index].open=true;});
    action(box,'Убрать сторис',()=>{if(confirm('Убрать сторис из списка?')){state.events.splice(index,1);render();}});
    get('stories').append(box);
  }
  for(const dish of state.menu) {
    const box=details(dish.name);
    field(box,'Название',dish,'name');
    field(box,'Краткое описание',dish,'desc','textarea');
    field(box,'Полное описание',dish,'fullDescription','textarea');
    media(box,'Фото блюда',dish,'image',images);
    const grid=document.createElement('div');grid.className='grid';box.append(grid);
    field(grid,'Цена, ₽',dish,'price','number');
    const nutritionFields=[field(grid,'Вес порции, г',dish,'grams','number'),
      ...['Калории','Белки','Жиры','Углеводы'].map((label,i)=>field(grid,label+' на 100 г',dish.nutrition,i,'number'))];
    const label=document.createElement('label');
    const reviewed=document.createElement('input');
    reviewed.type='checkbox';
    reviewed.checked=dish.nutritionVerified===true;
    reviewed.addEventListener('change',()=>{dish.nutritionVerified=reviewed.checked;});
    label.append(reviewed,'Вес и КБЖУ сверены с техкартой');
    box.append(label);
    for (const input of nutritionFields) input.addEventListener('input',()=>{
      reviewed.checked=false;
      dish.nutritionVerified=false;
    });
    get('dishes').append(box);
  }
}
get('login').addEventListener('submit',async event=>{
  event.preventDefault();
  token=get('token').value;
  try {
    state=await api('/api/admin/content');
    get('token').value='';get('login').hidden=true;get('editor').hidden=false;render();status('');
  } catch {token='';status('Вход не выполнен. Проверь ключ доступа и подключение.');}
});
get('logout').addEventListener('click',()=>{
  token='';state=null;['hero','stories','dishes','legal','requestList'].forEach(id=>get(id).replaceChildren());
  get('editor').hidden=true;get('login').hidden=false;status('');
});
get('save').addEventListener('click',async ()=>{
  if(!state)return;
  get('save').disabled=true;
  const editing=state;
  try {
    const result=await api('/api/admin/content',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(editing)});
    if(state===editing){editing.version=result.version;status('Изменения опубликованы на этом сервере.');}
  } catch(error) {
    status(error.message==='STALE_CONTENT'?'Меню уже обновили в другой сессии. Открой панель заново перед сохранением.':'Проверь поля и файлы. '+error.message);
  } finally {get('save').disabled=false;}
});
get('addStory').addEventListener('click',()=>{
  state.events.push({id:Date.now(),title:'Новая сторис',desc:'',tag:'',date:new Date().toISOString().slice(0,10),time:'',media:[{type:'image',src:''}]});
  render();get('stories').lastElementChild.open=true;
});
get('requests').addEventListener('click',async()=>{
  const editing=state;
  try {
    const rows=await api('/api/admin/requests');
    if(state!==editing)return;
    const list=get('requestList');list.replaceChildren();
    if(!rows.length)list.textContent='Заявок пока нет.';
    for(const row of rows){
      const card=document.createElement('article'),title=document.createElement('strong'),text=document.createElement('pre');
      title.textContent=(row.type==='order'?'Заказ':'Бронь')+' · '+new Date(row.created).toLocaleString('ru-RU')+' · '+(row.notified?'Telegram отправлен':'Без уведомления Telegram');
      const p=row.payload;
      text.textContent=[p.name,p.phone,p.fulfillment==='delivery'?'Доставка: '+p.address:p.fulfillment==='pickup'?'Самовывоз':'',
        ...[p.floor&&'Этаж: '+p.floor,p.entrance&&'Подъезд: '+p.entrance,p.intercom&&'Домофон: '+p.intercom,p.people&&'Персон: '+p.people,p.payment==='cash'?'Наличными':p.payment==='card'?'Картой при получении':'',p.comment,p.date&&p.date+' '+p.time+', гостей: '+p.guests].filter(Boolean),
        ...(p.lines||[]).map(line=>line.name+' × '+line.qty),p.total&&'Итого: '+p.total+' ₽'].filter(Boolean).join('\n');
      card.append(title,text);list.append(card);
    }
  } catch(error){status('Заявки не загрузились. '+error.message);}
});
