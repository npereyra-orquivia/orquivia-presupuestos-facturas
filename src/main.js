import './style.css';
import './controls.css';
import './sales-organization.css';
import { salesOrganization, saveSalesProject, saveProjectRecordLinks, removeProjectRecordLink, setQuoteOrganization } from './sales-organization.js';
import { salesProjectsPage, openProjectEditor, quoteOrganizationFields, bindQuoteOrganization } from './sales-organization-ui.js';
import './history-ui.css';
import './mail.css';
import './invoice-delivery.css';
import './app-update.css';
import './operations-health.css';
import './environment-notice.css';
import { installEnvironmentNotice } from './environment-notice.js';
import { renderOperationsHealth } from './operations-health.js';
import { startAppUpdates } from './app-update.js';
import { invoiceDeliveryBadge, invoiceDeliveryFilter, invoiceDeliveryPanel } from './invoice-delivery-ui.js';
import { invoiceDeliveryStatus, invoiceDeliveryLabel } from './domain.js';
import { version as appVersion } from '../package.json';
import { normalizeOrquivia } from './brand.js';
import { sortDocumentsNewestFirst } from './document-order.js';
import { recordHistoryMarkup, bindRecordHistory, compareWorkspaceEdits, renderConflictComparison, captureFormDraft, captureOperationScope, runScopedOperation } from './history-ui.js';
import { enhanceControls } from './controls.js';
import { cashCard, expensesPage, bindExpenses, expenseModal, openingBalanceModal } from './expense-ui.js';
import { reportsPage, bindReports } from './reports-ui.js';
import { taxModal } from './tax-ui.js';
import './statements.css';
import { statementsPage, bindStatements } from './statements-ui.js';
import './planning.css';
import { planningPage, bindPlanning } from './planning-ui.js';
import './distribution.css';
import { distributionPage, bindDistribution } from './distribution-ui.js';
import { renderDocumentPreview } from './document-preview.js';
import { documentPaymentTerms, paymentTermsLabel } from './payment-terms.js';
import { applyPaymentTermsForm } from './payment-terms-form.js';
import { documentClient, syncDocumentClients, resumeDocumentWithClient } from './document-clients.js';
import { periodReport } from './expenses.js';
import { monthlyCashActivity } from './cash-activity.js';
import { renderCashActivityChart } from './cash-chart.js';
import { renderFinancialTotals } from './financial-summary.js';
import { expenseImportModal } from './expense-import.js';
import { icon } from './icons.js';
import { todayISO, money, escapeHTML as esc, totals, documentAmounts, paidAmount, outstanding, status, alerts, nextNumber, createInvoiceFromQuote, validateDocument } from './domain.js';
import { demoState, emptyState } from './demo.js';
import { createBackend } from './backend.js';
import { publicConfigIsValid, prepareRestore, sessionShouldLock } from './security.js';
import { renderAccess, accountMarkup, bindPasswordForm } from './auth-ui.js';
import { parsePasswordRecoveryURL } from './password-recovery.js';
import { defaultPersonalProfile, validateProfile } from './personal-backend.js';
import { personalPage, bindPersonal, profileName, avatarMarkup } from './personal-ui.js';
import { createMailFeature } from './mail-integration.js';
import { registerPWA, pushCapability, devicePushSubscription, enableDevicePush, disableDevicePush } from './push-client.js';
import { defaultViewState, sanitizeViewState, parseViewRoute, applyViewRoute, viewRouteHash, readViewState, writeViewState, readActivityTime, writeActivityTime } from './view-state.js';
import { workspaceTreasuryPage, bindWorkspaceTreasury } from './workspace-treasury.js';
import './workspace-treasury.css';
import './workspace-theme.css';
import './workspace-finance-theme.css';
import './workspace-operations-theme.css';
import './sales-project-detail.css';
import { salesProjectDetailPage } from './sales-project-detail.js';
import { projectRecordLinkForm, bindProjectRecordLinks } from './sales-project-links-ui.js';
import { projectSupplierTags, saveProjectSupplierOffer, saveProjectSupplierTag, supplierOfferForecast } from './project-supplier-offers.js';
import { projectSupplierOfferForm, projectSupplierTagForm, readProjectSupplierOfferForm } from './project-supplier-offers-ui.js';
import './project-supplier-offers-ui.css';
import { workspaceBankPage, bindWorkspaceBank } from './workspace-bank-ui.js';
import { pruneBankMatches } from './workspace-bank-state.js';
import './workspace-bank-ui.css';

// Remove the one-use recovery credentials before any asynchronous startup work.
// They stay in memory only until the Auth SDK validates the recovery session.
let passwordRecoveryCallback=parsePasswordRecoveryURL(location.href);
if(passwordRecoveryCallback)window.history.replaceState(null,'',passwordRecoveryCallback.cleanURL);
const recoveryRedirectURL=new URL('.',location.href);recoveryRedirectURL.search='';recoveryRedirectURL.hash='';
const app=document.querySelector('#app'), modalRoot=document.querySelector('#modal-root');
installEnvironmentNotice({mode:import.meta.env.VITE_APP_MODE});
const logo=`${import.meta.env.BASE_URL}orquivia-logo.png`;
const brandLogo=`${import.meta.env.BASE_URL}orquivia-logo-full.svg`,markLogo=`${import.meta.env.BASE_URL}orquivia-logo-mark.svg`;
const documentLogo=`${import.meta.env.BASE_URL}orquivia-logo-wordmark.png`;
const mailEnabled=import.meta.env.VITE_DOCUMENT_MAIL==='true';
const production=!import.meta.env.DEV || import.meta.env.VITE_APP_MODE==='production';
if(production)startAppUpdates({version:appVersion,baseURL:import.meta.env.BASE_URL});
const demoAllowed=!production&&new URLSearchParams(location.search).has('demo');
const storageKey=demoAllowed?'orquivia.demo.v1':'orquivia.local.private.v2';
const localStore=demoAllowed?localStorage:sessionStorage;
const loadDemo=()=>{try{return validateState(JSON.parse(localStore.getItem(storageKey)))}catch{return demoAllowed?demoState():emptyState()}};
let state=emptyState(),page='dashboard',query='',filter='all',mode='locked',user=null,backend=null,busy=false,editor=null,previousFocus=null;
let lastActivityAt=Date.now(),accessUI=null,accessGeneration=0;
let viewState=defaultViewState(todayISO()),lastLocationKey='';
let appControlsCleanup=null,modalControlDisposers=[],modalCancel=null,personalBindingCleanup=null,planningBindingCleanup=null;
const distributionSession={draft:null,selectedId:''};
const bankSession={movements:[]};
let initialExpenseForecast=null;
function resetDistributionSession(){for(const key of Object.keys(distributionSession))delete distributionSession[key];distributionSession.draft=null;distributionSession.selectedId='';}
let personalProfile=defaultPersonalProfile(),personalPhotoUrl='',personalLoading=false,personalError='',personalBusy=false;
let personalDevice={capability:pushCapability(),ready:false,active:false,config:null};
let sidebarCollapsed=localStorage.getItem('orquivia.sidebar.collapsed')==='true';
let pendingAlertView=false;
let workspaceConflict=null;
let operationsEvidence=null,operationsEvidenceReceivedAt=null,operationsEvidenceLoading=false,operationsEvidenceError='',operationsEvidenceRequestedAt=null,operationsEvidenceTimer=null;
let config={url:import.meta.env.VITE_SUPABASE_URL||'',anonKey:import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY||''};
const mailFeature=mailEnabled?createMailFeature({getUser:()=>user,getMode:()=>mode,getBackend:()=>backend,getDocuments:()=>state.documents,scope:operationScope,
  root:modalRoot,logoUrl:documentLogo,openModal,closeModal,setCloseHandler:handler=>{modalCancel=handler},header:modalHeader,cleanup:registerModalCleanup,
  preview:documentPreview,clientFor:d=>clientFor(d),documentFor:id=>state.documents.find(d=>d.id===id),isBusy:()=>busy,isConflict:()=>Boolean(workspaceConflict),
  setBusy:value=>busy=value,toast,navigate:navTo,adopt:result=>{state=validateState(result.state);render();},
}):null;
if(!production)try{const saved=JSON.parse(localStorage.getItem('orquivia.connection')||'null');if(saved)config=saved}catch{}
const labels={dashboard:'Resumen',quotes:'Presupuestos',invoices:'Facturas',treasury:'Tesorería',bank:'Conciliación',expenses:'Gastos',forecast:'Previsión',scenarios:'Escenarios',reports:'Informes y gestor',statements:'Estados financieros',clients:'Clientes',projects:'Proyectos',reminders:'Recordatorios',settings:'Configuración',personal:'Mi espacio'};
function lockPrivate(message='',{restoring=false}={}){
  const generation=++accessGeneration,activeBackend=backend;
  appControlsCleanup?.();appControlsCleanup=null;planningBindingCleanup?.();planningBindingCleanup=null;resetPersonal();resetOperationsEvidence();
  resetDistributionSession();bankSession.movements=[];state=emptyState();user=null;mode='locked';editor=null;busy=false;workspaceConflict=null;viewState=defaultViewState(todayISO());closeModal(true);
  accessUI=renderAccess(app,{backend,logo,brandLogo,message,restoring,recoveryRedirectTo:recoveryRedirectURL.href,onAuthenticated:async({user:account,state:loaded,restored})=>{
    if(generation!==accessGeneration||backend!==activeBackend)return;
    const storedActivity=readActivityTime(sessionStorage,account.id),now=Date.now();
    if(restored&&storedActivity!==null&&sessionShouldLock({lastActivityAt:storedActivity,now})){
      await activeBackend.signOut();
      if(generation===accessGeneration)lockPrivate('La sesión se cerró tras 30 minutos sin actividad.');
      return;
    }
    user=account;state=validateState(loaded);mode='cloud';lastActivityAt=restored&&storedActivity!==null?storedActivity:now;
    writeActivityTime(sessionStorage,account.id,lastActivityAt);restoreNavigation();render();loadPersonal();
  }});
}
function connectBackend(){
  backend?.dispose();const active=createBackend(config);backend=active;
  active.onAuthStateChange((event,current)=>{
    if(backend!==active)return;
    if(mode==='cloud'&&(['SIGNED_OUT','ACCESS_REVOKED','MFA_REQUIRED'].includes(event)||(current&&user&&current.id!==user.id))){
      lockPrivate(event==='SIGNED_OUT'?'Sesión cerrada.':'Verifica tu acceso antes de continuar.',{restoring:event==='MFA_REQUIRED'});
      if(event==='MFA_REQUIRED')accessUI.resume().catch(e=>toast(e.message,true));
    }else if(event==='TOKEN_REFRESHED')user=current;
  });return active;
}
const statusLabels={draft:'Borrador',ready:'Preparado',sent:'Enviado',accepted:'Aceptado',rejected:'Rechazado',issued:'Pendiente',paid:'Pagada',partial:'Pago parcial',overdue:'Vencida',review:'Cobro por confirmar'};
const clientFor=d=>documentClient(d,state.clients);
const docName=d=>d.number||'Borrador';
const formatDate=s=>s ? new Intl.DateTimeFormat('es-ES',{day:'2-digit',month:'short',year:'numeric',timeZone:'UTC'}).format(new Date(s+'T12:00:00Z')):'—';
const badge=d=>{const v=status(d,state.payments);return `<span class="badge ${v}"><i></i>${statusLabels[v]||esc(v)}</span>`};
const field=(label,name,value='',type='text',extra='')=>`<label class="field"><span>${label}</span><input name="${name}" type="${type}" value="${esc(String(value??''))}" ${extra}></label>`;
const selectField=(label,name,options,value)=>`<label class="field"><span>${label}</span><select name="${name}">${options.map(([v,l])=>`<option value="${esc(v)}" ${v===value?'selected':''}>${esc(l)}</option>`).join('')}</select></label>`;
function toast(message,error=false){const t=document.createElement('div');t.className=`toast ${error?'error':''}`;t.textContent=message;document.querySelector('#toast-root').append(t);setTimeout(()=>t.remove(),6000)}
function validateState(value){return prepareRestore(value,{today:todayISO()})}
function operationScope(){return captureOperationScope({getMode:()=>mode,getIdentity:()=>user?.id||mode,getBackend:()=>backend,getGeneration:()=>accessGeneration})}
async function commit(change,message){
  if(mode==='locked'){toast('Inicia sesión antes de guardar.',true);return false}
  if(busy){toast('Espera a que termine el guardado.');return false}
  busy=true;const next=structuredClone(state),activeMode=mode,activeBackend=backend,isCurrent=operationScope();
  return runScopedOperation(isCurrent,async()=>{change(next);Object.assign(next,pruneBankMatches(next));next.documents.forEach(d=>d.total=totals(d).total);if(workspaceConflict){workspaceConflict.draft=next;mountConflictNotice();toast('Tu borrador sigue abierto. Revisa los cambios guardados antes de continuar.',true);return false}if(activeMode==='cloud')return (await activeBackend.saveState(next)).state;syncDocumentClients(state,next);const saved=validateState(next);localStore.setItem(storageKey,JSON.stringify(saved));return saved;},{
    onSuccess:saved=>{if(!saved)return false;state=validateState(saved);if(message)toast(message);render();return true;},
    onError:e=>{if(e.code==='VERSION_CONFLICT')captureWorkspaceConflict(next);toast(e.code==='VERSION_CONFLICT'?'Otra sesión guardó cambios. Tu borrador se conserva y el guardado está bloqueado hasta revisarlos.':`No se pudo guardar: ${e.message}`,true);return false;},
    onFinally:()=>{busy=false;},
  });
}
function captureWorkspaceConflict(draft,{documentId}={}){
  if(mode!=='cloud'||!user)return;
  workspaceConflict={base:structuredClone(state),draft:structuredClone(draft),documentId,latest:null,loading:false,confirmReload:false,identity:user.id,backend,generation:accessGeneration};mountConflictNotice();
}
function mountConflictNotice(){
  app.querySelectorAll('[data-edit-conflict]').forEach(node=>node.remove());modalRoot.querySelectorAll('[data-edit-conflict]').forEach(node=>node.remove());
  if(workspaceConflict&&(mode!=='cloud'||user?.id!==workspaceConflict.identity||backend!==workspaceConflict.backend||accessGeneration!==workspaceConflict.generation))workspaceConflict=null;
  if(!workspaceConflict||mode!=='cloud')return;
  const conflict=workspaceConflict,host=modalRoot.querySelector('.modal')||app.querySelector('main');if(!host)return;
  const notice=document.createElement('section');notice.className='edit-conflict';notice.dataset.editConflict='';notice.setAttribute('aria-label','Cambios de otra sesión');
  notice.innerHTML=`<h3 role="alert">Otra sesión ha guardado cambios</h3><p>Tu borrador sigue abierto. El guardado está bloqueado para conservar lo que ha hecho la otra usuaria. Puedes comparar ambas versiones y guardar una copia de tus datos.</p><div class="edit-conflict-actions"><button type="button" class="button secondary" data-compare-conflict ${conflict.loading?'disabled':''}>${conflict.loading?'Consultando…':'Comparar con la versión actual'}</button><button type="button" class="button secondary" data-copy-conflict>Guardar copia de mi borrador</button><button type="button" class="button secondary" data-reload-conflict>Cargar los datos actuales</button></div><div class="edit-conflict-status" role="status"></div><div class="edit-conflict-detail"></div><div class="edit-conflict-confirm" ${conflict.confirmReload?'':'hidden'}><p>Se cerrará este formulario sin guardar sus cambios y se abrirán los datos actuales. Si quieres conservar tu trabajo, guarda antes la copia del borrador. Las fotos y archivos pendientes deberán adjuntarse de nuevo.</p><div class="edit-conflict-actions"><button type="button" class="button primary" data-confirm-conflict>Volver a los datos guardados</button><button type="button" class="button secondary" data-cancel-conflict>Seguir revisando mi borrador</button></div></div>`;
  const header=host.querySelector('.modal-heading');if(header)header.after(notice);else host.prepend(notice);
  const isCurrent=()=>workspaceConflict===conflict&&mode==='cloud'&&user?.id===conflict.identity&&backend===conflict.backend&&accessGeneration===conflict.generation&&notice.isConnected;
  const showComparison=()=>{if(!conflict.latest)return;notice.querySelector('.edit-conflict-detail').innerHTML=renderConflictComparison(compareWorkspaceEdits(conflict.base,conflict.draft,conflict.latest.state,{documentId:conflict.documentId}));notice.querySelector('.edit-conflict-status').textContent=`Versión actual ${conflict.latest.version}. La comparación muestra tu último intento de guardado; puedes seguir editando y volver a guardar para actualizar esa copia.`;};showComparison();
  notice.querySelector('[data-compare-conflict]').onclick=async()=>{
    if(!isCurrent()||conflict.loading||busy)return;conflict.loading=true;const button=notice.querySelector('[data-compare-conflict]');button.disabled=true;button.textContent='Consultando…';
    try{const latest=await conflict.backend.peekState();if(!isCurrent())return;conflict.latest=latest;showComparison();
      const records=compareWorkspaceEdits(conflict.base,conflict.draft,latest.state,{documentId:conflict.documentId}),record=records[0];
      if(record){const history=await conflict.backend.recordHistory(record.entityType,record.entityId,1);if(!isCurrent())return;const entry=history[0];if(entry)notice.querySelector('.edit-conflict-status').textContent+=` Último cambio de este registro: ${entry.actorEmail||'cuenta autorizada'}, ${new Date(entry.createdAt).toLocaleString('es-ES',{timeZone:'Europe/Madrid'})}.`;}
    }catch(error){if(isCurrent())notice.querySelector('.edit-conflict-status').textContent=error.message;}finally{conflict.loading=false;if(isCurrent()){button.disabled=false;button.textContent='Comparar con la versión actual';}else if(workspaceConflict===conflict&&mode==='cloud'&&user?.id===conflict.identity&&backend===conflict.backend&&accessGeneration===conflict.generation)mountConflictNotice();}
  };
  notice.querySelector('[data-copy-conflict]').onclick=()=>{if(!isCurrent())return;download(JSON.stringify({type:'orquivia-edit-draft',exportedAt:new Date().toISOString(),records:compareWorkspaceEdits(conflict.base,conflict.draft,conflict.latest?.state,{documentId:conflict.documentId}),currentForm:captureFormDraft(modalRoot),note:'Copia de datos para revisión manual. No contiene los archivos pendientes ni sustituye los datos guardados.'},null,2),`orquivia-borrador-${todayISO()}.json`,'application/json');};
  const confirm=notice.querySelector('.edit-conflict-confirm');notice.querySelector('[data-reload-conflict]').onclick=()=>{if(!isCurrent())return;conflict.confirmReload=true;confirm.hidden=false;notice.querySelector('[data-confirm-conflict]').focus();};notice.querySelector('[data-cancel-conflict]').onclick=()=>{if(!isCurrent())return;conflict.confirmReload=false;confirm.hidden=true;notice.querySelector('[data-reload-conflict]').focus();};
  notice.querySelector('[data-confirm-conflict]').onclick=async()=>{if(!isCurrent()||busy)return;busy=true;const button=notice.querySelector('[data-confirm-conflict]'),scope=operationScope();button.disabled=true;try{const latest=validateState(await conflict.backend.loadState());if(!isCurrent())return;state=latest;workspaceConflict=null;busy=false;closeModal(true);render();toast('Datos actuales cargados. Revisa tu copia antes de introducir de nuevo los cambios.');}catch(error){if(isCurrent())notice.querySelector('.edit-conflict-status').textContent=error.message;}finally{if(scope())busy=false;if(scope()&&button.isConnected)button.disabled=false;}};
}
function viewIdentity(){return mode==='cloud'?user?.id:mode}
function activateView(){page=viewState.page;query=viewState[page]?.query||'';filter=viewState[page]?.filter||'all'}
function persistNavigation(historyMode='replace'){
  if(mode==='locked')return;
  viewState.page=page;writeViewState(sessionStorage,viewIdentity(),viewState,{today:todayISO()});
  const url=new URL(location.href);url.hash=viewRouteHash(viewState,{today:todayISO()});
  if(['alerts','reminders'].includes(url.searchParams.get('view')))url.searchParams.delete('view');
  if(url.href!==location.href)try{window.history[historyMode==='push'?'pushState':'replaceState'](null,'',url)}catch{}
  lastLocationKey=location.hash+'|'+location.search;
}
function restoreNavigation(){
  viewState=readViewState(sessionStorage,viewIdentity(),{today:todayISO()});
  viewState=applyViewRoute(viewState,pendingAlertView?{page:'reminders'}:parseViewRoute(location),{today:todayISO()});
  pendingAlertView=false;activateView();persistNavigation();
}
function setViewState(section,patch,{history='replace'}={}){
  if(mode==='locked'||!['quotes','invoices','expenses','reports'].includes(section))return;
  viewState=sanitizeViewState({...viewState,[section]:{...viewState[section],...patch}},{today:todayISO()});
  activateView();persistNavigation(history);
}
function navTo(value,{discardPlanning=false,projectId='',expenseForecast=null}={}){
  if(!Object.hasOwn(labels,value))return;
  const projectChanged=value==='projects'&&viewState.projects?.id!==projectId;
  const changed=page!==value||projectChanged;
  if(changed&&!discardPlanning&&planningBindingCleanup?.hasUnsaved?.()){
    confirmModal('Cambios de la simulación sin guardar','Guarda tu escenario para retomarlo después. Si continúas, se descartarán los cambios que aún no has guardado.',()=>{closeModal();navTo(value,{discardPlanning:true,projectId,expenseForecast})});return;
  }
  if(changed&&discardPlanning&&page==='scenarios')resetDistributionSession();
  if(value==='projects')viewState.projects={id:projectId};
  initialExpenseForecast=value==='forecast'?expenseForecast:null;
  viewState.page=value;activateView();persistNavigation(changed?'push':'replace');render();window.scrollTo(0,0);
}
function restoreHistoryView(){
  const key=location.hash+'|'+location.search;
  if(mode==='locked'||key===lastLocationKey)return;
  const route=parseViewRoute(location)||{page:'dashboard'};
  viewState=applyViewRoute(viewState,route,{today:todayISO()});activateView();persistNavigation();render();window.scrollTo(0,0);
}
window.addEventListener('popstate',restoreHistoryView);
window.addEventListener('hashchange',restoreHistoryView);
const workspaceSections=[
  ['Trabajo',['dashboard','projects','clients']],
  ['Ventas',['quotes','invoices']],
  ['Tesorería',['treasury','bank','expenses','forecast','scenarios']],
  ['Administración',['reports','statements','reminders','settings']],
];
const workspaceIcons={dashboard:'grid',quotes:'quote',invoices:'invoice',treasury:'euro',bank:'check',expenses:'invoice',forecast:'clock',scenarios:'report',
  reports:'report',statements:'report',clients:'clients',projects:'folder',reminders:'bell',settings:'settings'};
function workspaceNavigation(alertCount){
  return workspaceSections.map(([title,items])=>`<div class="workspace-nav-group" role="group" aria-label="${title}">
    <p class="workspace-nav-label" aria-hidden="true">${title}</p>
    ${items.map(id=>`<button data-nav="${id}" aria-label="${labels[id]}" title="${labels[id]}"${page===id?' aria-current="page"':''}
      class="nav-item ${page===id?'active':''}">${icon(workspaceIcons[id])}<span>${labels[id]}</span>${id==='reminders'&&alertCount?`<b>${alertCount}</b>`:''}</button>`).join('')}</div>`).join('');
}
function render(){
  appControlsCleanup?.();appControlsCleanup=null;personalBindingCleanup?.();personalBindingCleanup=null;planningBindingCleanup?.();planningBindingCleanup=null;
  if(mode==='locked'){lockPrivate();return}
  const due=alerts(state.documents,state.payments),name=profileName(personalProfile,user,mode);
  app.innerHTML=`<aside class="sidebar ${sidebarCollapsed?'is-collapsed':''}" id="primary-sidebar"><a class="brand" href="#" data-nav="dashboard" aria-label="Orquivia · Resumen"><img class="brand-full" src="${brandLogo}" alt="Orquivia"><img class="brand-mark" src="${markLogo}" alt=""></a><button class="icon-btn sidebar-toggle" data-action="sidebar-toggle" aria-controls="primary-sidebar" aria-expanded="${!sidebarCollapsed}" aria-label="${sidebarCollapsed?'Desplegar barra lateral':'Plegar barra lateral'}" title="${sidebarCollapsed?'Desplegar barra lateral':'Plegar barra lateral'}">${icon('chevron')}</button><button type="button" class="icon-btn mobile-menu-close" data-action="close-menu" aria-label="Ocultar menú">${icon('close')}</button><div class="workspace-label">TU ESPACIO DE TRABAJO</div><nav aria-label="Navegación principal">${workspaceNavigation(due.length)}</nav><div class="sidebar-bottom"><div class="profile"><button class="profile-main" data-nav="personal" aria-label="Mi espacio · ${esc(name)}" title="Mi espacio · ${esc(name)}">${avatarMarkup(name,personalPhotoUrl)}<span class="profile-copy"><strong>${esc(name)}</strong><small>${esc(normalizeOrquivia(state.company.name||'Orquivia'))}</small></span></button>${mode==='cloud'?`<button class="icon-btn" data-action="logout" aria-label="Cerrar sesión">${icon('logout')}</button>`:''}</div></div></aside><div class="shell ${sidebarCollapsed?'is-collapsed':''}"><header class="topbar"><div class="breadcrumb"><button class="icon-btn mobile-menu" data-action="menu" aria-controls="primary-sidebar" aria-expanded="false" aria-label="Abrir menú">${icon('menu')}</button><span>Mi empresa</span>${icon('chevron')}<strong>${labels[page]}</strong></div><div class="topbar-right"><span class="connection ${mode==='cloud'?'connected':''}"><i></i>${mode==='cloud'?'Conectado a Supabase':mode==='demo'?'Modo de prueba':'Preparación local'}</span><button class="notification-btn icon-btn" data-nav="reminders" aria-label="Ver ${due.length} recordatorios">${icon('bell')}${due.length?'<i></i>':''}</button><button class="topbar-profile" data-nav="personal" aria-label="Abrir mi espacio · ${esc(name)}" title="Mi espacio">${avatarMarkup(name,personalPhotoUrl,'small')}</button></div></header><main><div class="demo-strip ${mode==='cloud'?'hidden':''}">${icon('info')}<span>${mode==='demo'?'Datos de ejemplo.':'Datos reales en preparación local. Todavía no están publicados.'}</span><button data-nav="settings">Preparar mi empresa ${icon('arrow')}</button></div>${page==='dashboard'?dashboard():page==='quotes'||page==='invoices'?documentsPage():page==='treasury'?workspaceTreasuryPage(state,{today:todayISO()}):page==='bank'?workspaceBankPage(state,bankSession,{today:todayISO(),dateLabel:formatDate}):page==='expenses'?expensesPage(state,viewState.expenses):page==='reports'?reportsPage(state,viewState.reports):page==='statements'?statementsPage(state,viewState.statements):page==='forecast'?planningPage(state,{today:todayISO(),page}):page==='scenarios'?distributionPage(state,{today:todayISO(),session:distributionSession}):page==='clients'?clientsPage():page==='projects'?projectsPage():page==='reminders'?remindersPage():page==='personal'?personalPage({profile:personalProfile,user,photoUrl:personalPhotoUrl,mode,loading:personalLoading,error:personalError,device:personalDevice,account:mode==='cloud'?accountMarkup():''}):settingsPage()}</main><footer class="app-footer"><span>Orquivia · Un poco menos de administración, un poco más de calma.</span><span>${mode==='cloud'?'Sesión privada · '+esc(user?.email||''):'Preparación en este ordenador'}</span></footer></div>`;
  app.querySelector('.app-footer > span').append(` · v${appVersion}`);
  if(mailEnabled&&page==='personal'){const host=document.createElement('div');app.querySelector('main').append(host);mailFeature.mountSettings(host);}
  const expenseForecast=initialExpenseForecast;initialExpenseForecast=null;
  bindApp();
  if(page==='treasury')bindWorkspaceTreasury(app,{getState:()=>state,today:todayISO(),openForecastRecord});
  if(page==='bank')bindWorkspaceBank(app,{getState:()=>state,commit,refresh:render,notify:toast,session:bankSession,openRecord:openForecastRecord,today:todayISO(),dateLabel:formatDate});
  bindExpenses(app,expenseContext());bindReports(app,expenseContext());bindStatements(app,expenseContext());planningBindingCleanup=page==='scenarios'?bindDistribution(app,{getState:()=>state,commit,toast,today:todayISO(),session:distributionSession}):bindPlanning(app,{getState:()=>state,commit,toast,today:todayISO(),page,openForecastRecord,initialExpenseForecast:expenseForecast,onSupplierForecastSaved:projectId=>navTo('projects',{projectId})});personalBindingCleanup=bindPersonal(app,personalContext());appControlsCleanup=enhanceControls(app);mountConflictNotice();mountOperationsEvidence();
}
function projectsPage(){
  const project=salesOrganization(state).projects.find(item=>item.id===viewState.projects?.id);
  if(project)return salesProjectDetailPage(state,project,{dateLabel:formatDate,today:todayISO()});
  return salesProjectsPage(state,{dateLabel:formatDate});
}
function heading(title,description='',action=''){return `<div class="page-heading"><div><h1>${title}</h1>${description?`<p>${description}</p>`:''}</div>${action}</div>`}
const newButton=(kind='quote')=>`<button class="button primary" data-action="new" data-kind="${kind}">${icon('plus')}${kind==='invoice'?'Nueva factura':'Nuevo presupuesto'}</button>`;
function dashboard(){
  const historicalReport=periodReport(state,{type:'all'}),cashActivity=monthlyCashActivity(state,{type:'all'});
  const invoices=state.documents.filter(d=>d.kind==='invoice'&&d.status!=='draft');
  const confirmed=invoices.filter(d=>!d.paymentReviewNeeded);
  const pending=confirmed.reduce((n,d)=>n+outstanding(d,state.payments),0), paid=confirmed.reduce((n,d)=>n+paidAmount(d,state.payments),0);
  const overdue=invoices.filter(d=>status(d,state.payments)==='overdue');
  const quotes=state.documents.filter(d=>d.kind==='quote'&&['ready','sent','accepted'].includes(d.status));
  const month=todayISO().slice(0,7);const billed=invoices.filter(d=>d.date.startsWith(month)).reduce((n,d)=>n+totals(d).total,0);
  const a=alerts(state.documents,state.payments);
  return heading('Resumen','',newButton())+reviewBanner()+renderFinancialTotals(historicalReport,cashActivity,{overview:true})+cashCard(state)+`<section class="stats-grid" aria-label="Resumen del negocio"><article class="stat"><div class="stat-top"><span>Pendiente de cobro</span><span class="stat-icon green">${icon('euro')}</span></div><strong>${money(pending)}</strong><small>${confirmed.filter(d=>outstanding(d,state.payments)>0).length} facturas por cobrar</small></article><article class="stat"><div class="stat-top"><span>Facturado este mes</span><span class="stat-icon blue">${icon('invoice')}</span></div><strong>${money(billed)}</strong><small>Según la fecha de emisión</small></article><article class="stat"><div class="stat-top"><span>Facturas vencidas</span><span class="stat-icon orange">${icon('clock')}</span></div><strong>${overdue.length}<span class="stat-unit">${overdue.length===1?'factura':'facturas'}</span></strong><small class="${overdue.length?'text-danger':''}">${money(overdue.reduce((n,d)=>n+outstanding(d,state.payments),0))} por revisar</small></article><article class="stat"><div class="stat-top"><span>Presupuestos en curso</span><span class="stat-icon purple">${icon('quote')}</span></div><strong>${quotes.length}<span class="stat-unit">proyectos</span></strong><small>${quotes.filter(d=>d.status==='ready').length} preparados · ${quotes.filter(d=>d.status==='accepted').length} aceptados · ${quotes.filter(d=>d.status==='sent').length} enviados</small></article></section><div class="dashboard-cash-layout">${renderCashActivityChart(cashActivity,{compact:true,showTotals:false})}<section class="card collection"><div class="card-header"><div><h2>El estado de tus cobros</h2><p>Facturas emitidas</p></div>${icon('euro')}</div><div class="donut" style="--percent:${paid+pending?Math.min(100,paid/(paid+pending)*100):0}%"><div><small>Ya cobrado</small><strong>${money(paid)}</strong></div></div><div class="collection-legend"><div><span><i class="green-dot"></i>Cobrado</span><strong>${money(paid)}</strong></div><div><span><i class="pale-dot"></i>Pendiente</span><strong>${money(pending)}</strong></div></div></section></div><div class="lower-grid"><section class="card documents-card"><div class="card-header"><div><h2>Tus últimos documentos</h2><p>De la primera propuesta al último cobro</p></div><button class="text-button" data-nav="invoices">Ver facturas ${icon('arrow')}</button></div>${table(sortDocumentsNewestFirst(state.documents).slice(0,5),true)}</section><section class="card reminder-card"><div class="card-header"><h2>Para tener en cuenta</h2><span class="count-chip">${a.length}</span></div>${a.slice(0,3).map(alertCard).join('')||`<div class="calm-state">${icon('check')}<h3>Todo al día</h3><p>Los avisos de cobros y contratos aparecerán aquí.</p></div>`}<button class="text-button bottom-link" data-nav="reminders">Todos los recordatorios ${icon('arrow')}</button></section></div>`;
}
function reviewBanner(){
  const count=state.documents.filter(d=>d.kind==='invoice'&&d.paymentReviewNeeded).length;
  return count?'<div class="note-banner">'+icon('info')+'<p>'+count+' facturas importadas tienen el cobro por confirmar. Sus importes no se incluyen en el saldo pendiente hasta revisar los pagos.</p><button class="text-button" data-nav="reminders">Revisar</button></div>':'';
}
function table(docs,compact=false){const invoiceTable=!compact&&page==='invoices';return `<div class="table-scroll"><table><thead><tr><th>Documento / cliente</th>${compact?'':'<th>Emisión</th>'}<th>Importe</th><th>${invoiceTable?'Cobro':'Estado'}</th>${invoiceTable?'<th>Envío</th>':''}<th>${compact?'':'Vencimiento'}</th></tr></thead><tbody>${docs.map(d=>`<tr><td><button class="doc-link" data-action="view" data-id="${esc(d.id)}"><span class="doc-icon ${d.kind}">${icon(d.kind==='invoice'?'invoice':'quote')}</span><span><strong>${esc(docName(d))}</strong><small>${esc(clientFor(d).name)}</small></span></button></td>${compact?'':`<td class="date-cell">${formatDate(d.date)}</td>`}<td class="amount">${money(documentAmounts(d).total)}</td><td>${badge(d)}</td>${invoiceTable?`<td>${invoiceDeliveryBadge(d)}</td>`:''}<td>${compact?`<button class="icon-btn" data-action="view" data-id="${esc(d.id)}" aria-label="Ver ${esc(docName(d))}">${icon('chevron')}</button>`:`<span class="date-cell">${formatDate(d.dueDate)}</span>`}</td></tr>`).join('')||`<tr><td colspan="${invoiceTable?6:5}"><div class="empty-state">Aquí empieza tu próximo proyecto.<br><small>Crea un documento para verlo en esta lista.</small></div></td></tr>`}</tbody></table></div>`}

function documentsPage(){
  const kind=page==='invoices'?'invoice':'quote',delivery=kind==='invoice'?viewState.invoices.deliveryFilter:'all';
  let docs=state.documents.filter(d=>d.kind===kind).filter(d=>`${d.number} ${clientFor(d).name} ${d.title||''} ${d.po||''}`.toLowerCase().includes(query.toLowerCase())).filter(d=>filter==='all'||status(d,state.payments)===filter).filter(d=>delivery==='all'||invoiceDeliveryStatus(d)===delivery);
  const filters=kind==='invoice'?['all','draft','review','issued','partial','overdue','paid']:['all','draft','ready','sent','accepted','rejected'];
  return heading(kind==='invoice'?'Facturas':'Presupuestos','',newButton(kind))+`<section class="card"><div class="list-toolbar"><div class="search-box">${icon('search')}<input id="search" placeholder="Buscar número, cliente o concepto…" value="${esc(query)}" aria-label="Buscar documentos"></div>${kind==='invoice'?invoiceDeliveryFilter(delivery):''}<button class="button secondary" data-action="csv">${icon('download')}Exportar CSV</button></div><div class="tabs" role="group" aria-label="${kind==='invoice'?'Filtrar por estado de cobro':'Filtrar por estado'}">${filters.map(f=>`<button data-filter="${f}" class="${filter===f?'selected':''}">${f==='all'?'Todas':statusLabels[f]}<span>${state.documents.filter(d=>d.kind===kind&&(f==='all'||status(d,state.payments)===f)).length}</span></button>`).join('')}</div>${table(sortDocumentsNewestFirst(docs))}<div class="table-footer">${docs.length} ${kind==='invoice'?'facturas':'presupuestos'}<span>Selecciona un documento para ver sus detalles</span></div></section>`;
}

function clientsPage(){return heading('Clientes','',`<button class="button primary" data-action="new-client">${icon('plus')}Nuevo cliente</button>`)+`<div class="clients-grid">${state.clients.map((c,i)=>{const docs=state.documents.filter(d=>d.clientId===c.id);const pending=docs.filter(d=>d.kind==='invoice'&&d.status!=='draft'&&!d.paymentReviewNeeded).reduce((n,d)=>n+outstanding(d,state.payments),0);return `<article class="card client-card"><div class="client-head"><span class="client-avatar tone-${i%4}">${esc(c.name.split(' ').map(s=>s[0]).slice(0,2).join(''))}</span><button class="icon-btn" data-action="edit-client" data-id="${esc(c.id)}" aria-label="Editar ${esc(c.name)}">${icon('edit')}</button></div><h2>${esc(c.name)}</h2><p>${esc(c.contact||c.taxId||'Datos por completar')}</p><div class="client-contact">${icon('mail')}<span>${esc(c.email||'Sin email')}</span></div><div class="client-footer"><span>${docs.length} documentos</span><strong>${money(pending)} <small>pendiente</small></strong></div></article>`}).join('')||`<div class="card empty-state">Añade tu primer cliente para empezar a preparar documentos.</div>`}</div>`}
function alertCard(a){const d=state.documents.find(d=>d.id===a.documentId);return `<article class="alert-item ${a.severity}"><span class="alert-icon">${icon(a.type==='contract'?'quote':'clock')}</span><div><strong>${esc(a.title)}</strong><p>${esc(clientFor(d).name)} · ${esc(docName(d))}</p><small>${a.type==='payment'?money(outstanding(d,state.payments))+' · ':''}${formatDate(a.date)}</small></div><button class="icon-btn" data-action="view" data-id="${esc(d.id)}" aria-label="Revisar ${esc(docName(d))}">${icon('chevron')}</button></article>`}
function remindersPage(){const a=alerts(state.documents,state.payments);const upcoming=state.documents.filter(d=>d.status!=='draft'&&d.status!=='rejected').flatMap(d=>[{type:'payment',date:d.kind==='invoice'&&!d.paymentReviewNeeded&&outstanding(d,state.payments)>0?d.dueDate:null},{type:'contract',date:!d.contractReceived?d.contractExpectedDate:null}].filter(x=>x.date&&x.date>todayISO()).map(x=>({...x,d}))).sort((a,b)=>a.date.localeCompare(b.date));return heading('Recordatorios','Revisa los cobros y contratos cuya fecha ha llegado.',`<button class="button secondary" data-action="browser-notifications">${icon('bell')}Personalizar mis avisos</button>`)+`<div class="reminders-layout"><section class="card"><div class="card-header"><h2>Necesitan tu atención</h2><span class="count-chip">${a.length}</span></div>${a.map(alertCard).join('')||'<div class="empty-state">Todo al día. No tienes plazos pendientes de revisar.</div>'}</section><section class="card"><div class="card-header"><h2>Lo que viene</h2>${icon('clock')}</div>${upcoming.slice(0,15).map(({d,type,date})=>`<article class="upcoming-item"><div class="date-tile"><strong>${new Date(date+'T12:00:00Z').getUTCDate()}</strong><small>${new Intl.DateTimeFormat('es-ES',{month:'short',timeZone:'UTC'}).format(new Date(date+'T12:00:00Z'))}</small></div><div><strong>${type==='contract'?'Recibir contrato':'Recibir pago'}</strong><p>${esc(clientFor(d).name)} · ${esc(docName(d))}</p></div><button class="icon-btn" data-action="view" data-id="${esc(d.id)}" aria-label="Ver documento">${icon('chevron')}</button></article>`).join('')||'<div class="empty-state">Los próximos plazos aparecerán aquí.</div>'}</section></div><div class="note-banner">${icon('info')}<p>Configura tus preferencias en Mi espacio y activa los avisos en cada dispositivo. En el iPhone, añade primero Orquivia a la pantalla de inicio. Los pagos se confirman al registrarlos.</p></div>`}
function settingsPage(){
  const c=state.company,admin=mode!=='cloud'||backend.workspaceInfo()?.role==='admin';
  return heading('Configuración')+
  '<div class="settings-grid"><form id="company-form" class="card settings-card"><div class="card-header"><div><h2>Datos de la empresa</h2><p>Aparecen en los nuevos presupuestos y facturas</p></div>'+icon('settings')+'</div>'+
  (admin?'':'<p class="field-hint">La administradora gestiona los datos fiscales y bancarios de la empresa.</p>')+
  '<fieldset '+(admin?'':'disabled')+'><div class="form-grid">'+
  field('Nombre comercial','name',normalizeOrquivia(c.name),'text','required')+field('Razón social','legalName',normalizeOrquivia(c.legalName))+field('NIF / CIF','taxId',c.taxId)+field('Email','email',c.email,'email')+
  field('Teléfono','phone',c.phone)+field('Dirección completa','address',c.address)+field('IBAN','iban',c.iban)+field('SWIFT / BIC','bic',c.bic)+
  field('IVA por defecto (%)','vat',c.vat,'number','min="0" max="100" step="0.01"')+field('Retención por defecto (%)','withholding',c.withholding,'number','min="0" max="100" step="0.01"')+
  field('Plazo de pago (días)','paymentTerms',c.paymentTerms,'number','min="0" max="365"')+field('Email para tus recordatorios','notificationEmail',c.notificationEmail,'email')+
  '</div><label class="field"><span>Texto de privacidad del documento</span><textarea name="privacyText" rows="4">'+esc(c.privacyText||'')+'</textarea></label><label class="checkbox-label"><input type="checkbox" name="emailNotifications" '+(c.emailNotifications?'checked':'')+'>Quiero recibir un resumen diario de mis plazos por email</label><p class="field-hint">El servicio de avisos debe estar configurado en Supabase.</p><div class="form-footer"><button class="button primary">Guardar datos</button></div></fieldset></form><div class="settings-side">'+
  (mode==='cloud'?'<section class="card settings-card"><h2>Tu espacio personal</h2><p class="settings-copy">Tu foto, preferencias de avisos y seguridad de la cuenta.</p><button class="button secondary" data-nav="personal">Abrir mi espacio</button></section>'+'<section class="card settings-card"><h2>Empresa compartida</h2><p class="settings-copy">Nicole y Liliana trabajan sobre los mismos documentos. Los cambios se guardan en Supabase y quedan en el historial.</p><button class="button secondary" data-action="reload">Recargar datos de la empresa</button></section>':
  '<section class="card settings-card"><div class="card-header"><h2>Conectar el proyecto de Supabase</h2>'+icon('shield')+'</div><form id="connection-form">'+field('URL de tu proyecto','url',config.url,'url','required placeholder="https://tu-proyecto.supabase.co"')+field('Clave pública (publishable)','anonKey',config.anonKey,'password','required autocomplete="off" placeholder="sb_publishable_…"')+'<p class="field-hint">La importación definitiva se realizará desde el servidor. Las claves secretas se rechazan en este formulario.</p><button class="button secondary full">Conectar e iniciar sesión</button></form></section>')+
  '<section class="card settings-card"><h2>Copias de seguridad</h2><p class="settings-copy">La copia JSON contiene datos privados y las referencias de los justificantes. Los archivos se descargan desde Informes y gestor, por trimestre, año o todo el histórico.</p><div class="backup-actions"><button class="button secondary" data-action="backup">'+icon('download')+'Descargar copia</button>'+
  (mode==='cloud'?'<p class="field-hint">Las restauraciones de la empresa se realizan mediante el procedimiento de administración, conservando la numeración y el historial.</p>':'<label class="button secondary">'+icon('upload')+'Restaurar copia<input id="restore-input" class="visually-hidden" type="file" accept=".json,application/json"></label>')+
  '</div></section>'+operationsHealthMarkup()+'</div></div>';
}
function operationsHealthMarkup(){return renderOperationsHealth(state,{role:mode==='cloud'?backend.workspaceInfo()?.role:null,version:appVersion,evidence:operationsEvidence,evidenceReceivedAt:operationsEvidenceReceivedAt,now:performance.now(),evidenceLoading:operationsEvidenceLoading,evidenceError:operationsEvidenceError})}
function resetOperationsEvidence(){clearTimeout(operationsEvidenceTimer);operationsEvidenceTimer=null;operationsEvidence=null;operationsEvidenceReceivedAt=null;operationsEvidenceLoading=false;operationsEvidenceError='';operationsEvidenceRequestedAt=null}
function refreshOperationsEvidencePanel(){
  const panel=app.querySelector('.operations-health');if(!panel||page!=='settings'||mode!=='cloud')return;
  const detailsOpen=Boolean(panel.querySelector('details')?.open);panel.outerHTML=operationsHealthMarkup();
  const details=app.querySelector('.operations-health details');if(details&&detailsOpen)details.open=true;
}
function mountOperationsEvidence(){
  clearTimeout(operationsEvidenceTimer);operationsEvidenceTimer=null;
  if(page!=='settings'||mode!=='cloud'||backend?.workspaceInfo()?.role!=='admin')return;
  refreshOperationsEvidencePanel();
  // Refresh just this read-only panel. A late response must not replace an open
  // company form, reset its unsaved fields, or cross an account/session change.
  const scope=operationScope();operationsEvidenceTimer=setTimeout(()=>{if(scope())mountOperationsEvidence()},60000);
  const now=performance.now();
  if(operationsEvidenceLoading||(operationsEvidenceRequestedAt!==null&&now-operationsEvidenceRequestedAt<60000))return;
  operationsEvidenceLoading=true;operationsEvidenceError='';operationsEvidenceRequestedAt=now;refreshOperationsEvidencePanel();
  const activeBackend=backend;
  void activeBackend.operationsHealth().then(evidence=>{
    if(!scope())return;operationsEvidence=evidence;operationsEvidenceReceivedAt=performance.now();
  }).catch(()=>{
    if(!scope())return;operationsEvidence=null;operationsEvidenceReceivedAt=null;operationsEvidenceError='No se ha podido comprobar la evidencia del servidor.';
  }).finally(()=>{
    if(!scope())return;operationsEvidenceLoading=false;refreshOperationsEvidencePanel();
  });
}
function bindApp(){
  app.querySelectorAll('[data-nav]').forEach(b=>b.onclick=e=>{e.preventDefault();navTo(b.dataset.nav)});
  app.querySelectorAll('[data-action]').forEach(b=>b.onclick=()=>action(b.dataset.action,b.dataset.id,b.dataset.kind));
  app.querySelectorAll('[data-filter]').forEach(b=>b.onclick=()=>{setViewState(page,{filter:b.dataset.filter});render()});
  const delivery=app.querySelector('#invoice-delivery-filter');if(delivery)delivery.onchange=()=>{setViewState('invoices',{deliveryFilter:delivery.value});render()};
  const search=app.querySelector('#search');if(search)search.oninput=()=>{const pos=search.selectionStart;setViewState(page,{query:search.value});render();const n=app.querySelector('#search');n.focus();n.setSelectionRange(pos,pos)};
  const companyForm=app.querySelector('#company-form');if(companyForm)companyForm.onsubmit=async e=>{e.preventDefault();const f=new FormData(companyForm),c=Object.fromEntries(f);for(const key of ['vat','withholding','paymentTerms'])c[key]=Number(c[key]);c.emailNotifications=f.has('emailNotifications');if(c.emailNotifications&&!c.notificationEmail){toast('Añade el email al que quieres recibir los recordatorios.',true);return}await commit(s=>Object.assign(s.company,c),'Datos de empresa guardados.')};
  const passwordForm=app.querySelector('#password-form');
  if(passwordForm)bindPasswordForm(passwordForm,{backend,onError:m=>toast(m,true),onComplete:()=>lockPrivate('Contraseña cambiada. Entra de nuevo con la nueva contraseña.')});
  const connectionForm=app.querySelector('#connection-form');
  if(connectionForm)connectionForm.onsubmit=async e=>{
    e.preventDefault();const f=new FormData(connectionForm),candidate={url:f.get('url').trim(),anonKey:f.get('anonKey').trim()};
    if(!publicConfigIsValid(candidate)){toast('Usa la URL de Supabase y una clave pública publishable o anon.',true);return}
    config=candidate;localStorage.setItem('orquivia.connection',JSON.stringify(config));connectBackend();lockPrivate();
  };
  const restore=app.querySelector('#restore-input');if(restore)restore.onchange=async()=>{const file=restore.files[0];if(!file)return;try{if(file.size>10*1024*1024)throw new Error('La copia supera 10 MB.');const parsed=JSON.parse(await file.text());const incoming=validateState(parsed.state||parsed);confirmModal('Restaurar copia','Se sustituirán los datos de este espacio por los de la copia seleccionada. Descarga una copia actual antes de continuar.',async()=>{if(await commit(s=>{delete s.salesOrganization;delete s.supplierOffers;delete s.bankReconciliation;Object.assign(s,incoming)},'Copia restaurada.')){bankSession.movements=[];closeModal()}});}catch(e){toast(e.message,true)}};
}
function safePublicKey(key){return publicConfigIsValid({url:config.url,anonKey:key})}
async function action(name,id,kind){const d=state.documents.find(x=>x.id===id);
  if(name==='new-expense')expenseModal(expenseContext());
  if(name==='expense-import')expenseImportModal(expenseContext());
  if(name==='opening-balance')openingBalanceModal(expenseContext());
  if(name==='new')documentModal(null,kind||'quote');
  if(name==='view'&&d)detailModal(d);
  if(name==='new-client')clientModal();
  if(name==='open-project'){
    if(salesOrganization(state).projects.some(item=>item.id===id)){
      navTo('projects',{projectId:id});
      document.getElementById('sales-project-title')?.focus();
    }
  }
  if(name==='link-project-records'){
    const project=salesOrganization(state).projects.find(item=>item.id===id);
    if(project)openProjectLinks(project);
  }
  if(name==='new-supplier-tag'){
    const project=salesOrganization(state).projects.find(row=>row.id===id);
    if(project)openSupplierTag(project);
    return;
  }
  if(name==='new-supplier-offer'||name==='edit-supplier-offer'||name==='forecast-supplier-offer'){
    const offer=name==='new-supplier-offer'?null:state.supplierOffers?.offers.find(row=>row.id===id);
    if(name!=='new-supplier-offer'&&!offer)return;
    const project=salesOrganization(state).projects.find(row=>row.id===(offer?.projectId||id));
    if(!project)return;
    if(name==='forecast-supplier-offer'){
      const forecast=supplierOfferForecast(state,offer);
      navTo('forecast',{expenseForecast:forecast?{id:forecast.id}:{projectId:project.id,offer}});
    }else openSupplierOffer(project,offer);
    return;
  }
  if(name==='view-project-expense'){
    const cost=(state.expenses||[]).find(item=>item.id===id);
    if(cost)expenseModal(expenseContext(),cost);
  }
  if(name==='new-project'||name==='edit-project'){
    const project=salesOrganization(state).projects.find(item=>item.id===id);
    if(name==='new-project'||project)openProjectEditor(projectContext(),project);
  }
  if(name==='new-project-forecast'||name==='edit-project-forecast'){
    navTo('forecast',{expenseForecast:name==='edit-project-forecast'?{id}:{projectId:id}});return;
  }
  if(name==='new-project-quote'){
    const project=salesOrganization(state).projects.find(item=>item.id===id);
    if(project)documentModal(null,'quote',null,{projectId:project.id,clientId:project.clientId});
  }
  if(name==='edit-client')clientModal(state.clients.find(c=>c.id===id));
  if(name==='sidebar-toggle'){
    sidebarCollapsed=!sidebarCollapsed;localStorage.setItem('orquivia.sidebar.collapsed',String(sidebarCollapsed));
    app.querySelector('.sidebar')?.classList.toggle('is-collapsed',sidebarCollapsed);app.querySelector('.shell')?.classList.toggle('is-collapsed',sidebarCollapsed);
    const toggle=app.querySelector('.sidebar-toggle'),label=sidebarCollapsed?'Desplegar barra lateral':'Plegar barra lateral';toggle?.setAttribute('aria-expanded',String(!sidebarCollapsed));toggle?.setAttribute('aria-label',label);toggle?.setAttribute('title',label);
  }
  if(name==='reload-personal')await loadPersonal();
  if(name==='menu'||name==='close-menu'){
    const sidebar=app.querySelector('.sidebar'), toggle=app.querySelector('.mobile-menu');
    const open=sidebar.classList.toggle('mobile-open',name==='menu'&&!sidebar.classList.contains('mobile-open'));
    toggle.setAttribute('aria-expanded',String(open));
    if(open)sidebar.querySelector('.mobile-menu-close')?.focus();else toggle.focus();
  }
  if(name==='backup')download(JSON.stringify({version:1,exportedAt:new Date().toISOString(),state},null,2),`orquivia-copia-${todayISO()}.json`,'application/json');
  if(name==='csv')exportCSV();
  if(name==='clear-demo')confirmModal('Empezar sin ejemplos','Se eliminarán los clientes, sus proyectos y ofertas, los documentos y los cobros de este navegador.',async()=>{if(await commit(s=>{s.clients=[];s.documents=[];s.payments=[];delete s.salesOrganization;delete s.supplierOffers},'Tu espacio está listo.'))closeModal()});
  if(name==='reset-demo')confirmModal('Restablecer la demostración','Se sustituirán los datos locales por los ejemplos originales.',async()=>{if(await commit(s=>{delete s.salesOrganization;delete s.supplierOffers;Object.assign(s,demoState())},'Ejemplos restablecidos.'))closeModal()});
  if(name==='reload'){if(workspaceConflict){mountConflictNotice();(modalRoot.querySelector('[data-reload-conflict]')||app.querySelector('[data-reload-conflict]'))?.click();}else try{state=validateState(await backend.loadState()||emptyState());render();toast('Datos de la nube recargados.')}catch(e){toast(e.message,true)}};
  if(name==='logout')try{await backend.signOut();lockPrivate('Sesión cerrada.')}catch(e){toast(e.message,true)};
  if(name==='browser-notifications')navTo('personal');
  if(name==='mfa'){lockPrivate();await accessUI.enroll();}
  if(name==='audit')try{const entries=await backend.auditLog();openModal(modalHeader('Historial de cambios')+'<div class="audit-list">'+entries.map(v=>'<p><strong>'+esc(v.actor_email||'Administración')+'</strong> · '+esc(v.event)+'<small>'+esc(new Date(v.created_at).toLocaleString('es-ES',{timeZone:'Europe/Madrid'}))+' · versión '+esc(v.workspace_version)+'</small></p>').join('')+'</div>');}catch(e){toast(e.message,true)};

}
function disposeModalControls(){modalControlDisposers.splice(0).forEach(dispose=>dispose())}
function registerModalCleanup(dispose){modalControlDisposers.push(dispose);return()=>{const index=modalControlDisposers.indexOf(dispose);if(index>=0)modalControlDisposers.splice(index,1)}}
function enhanceModal(onCreateClient,onEditClient){modalControlDisposers.push(enhanceControls(modalRoot,{onCreateClient,onEditClient}))}
function expenseContext(){return {getState:()=>state,getMode:()=>mode,getIdentity:()=>user?.id||mode,getBackend:()=>backend,operationScope,getViewState:section=>structuredClone(viewState[section]),setViewState,registerModalCleanup,modalRoot,logo:documentLogo,openModal,modalHeader,closeModal,confirmModal,commit,render,toast,validate:validateState,isBusy:()=>busy,isSaveBlocked:()=>Boolean(workspaceConflict),showEditConflict:mountConflictNotice,setBusy:value=>busy=value,enhance:()=>enhanceModal()}}
function openProjectLinks(project){
  openModal(modalHeader('Vincular registros',project.name)+projectRecordLinkForm(state,project.id,{dateLabel:formatDate}));
  bindProjectRecordLinks(modalRoot.querySelector('#sales-project-link-form'),async selection=>{
    if(await commit(next=>saveProjectRecordLinks(next,project.id,selection),'Vínculos guardados.')){
      closeModal();
      app.querySelector('[data-action="link-project-records"]')?.focus();
    }
  });
}
function openSupplierOffer(project,offer){
  const today=todayISO();
  const tags=projectSupplierTags(state,project.id);
  openModal(modalHeader(offer?'Editar oferta de proveedor':'Nueva oferta de proveedor',project.name)+projectSupplierOfferForm(offer,{today,tags}));
  const form=modalRoot.querySelector('#project-supplier-offer-form');
  form.onsubmit=async event=>{
    event.preventDefault();
    const values=readProjectSupplierOfferForm(form);
    const saved=await commit(next=>saveProjectSupplierOffer(next,project.id,offer?.id,values,{today}),'Oferta de proveedor guardada.');
    if(saved){
      closeModal();
      app.querySelector('[data-action="new-supplier-offer"]')?.focus();
    }
  };
  enhanceModal();
}
function openSupplierTag(project){
  openModal(modalHeader('Nueva etiqueta',project.name)+projectSupplierTagForm());
  const form=modalRoot.querySelector('#project-supplier-tag-form');
  form.onsubmit=async event=>{
    event.preventDefault();
    const name=String(new FormData(form).get('name')||'');
    if(await commit(next=>saveProjectSupplierTag(next,project.id,name),'Etiqueta creada.')){
      closeModal();
      app.querySelector('[data-action="new-supplier-tag"]')?.focus();
    }
  };
}
function projectContext(){
  return {getState:()=>state,modalRoot,openModal,modalHeader,closeModal,enhanceModal,toast,
    openNewClient:onSaved=>clientModal(null,{onSaved}),
    saveProject:(value,id)=>commit(s=>saveSalesProject(s,id,value),'Proyecto guardado.')};
}
function openForecastRecord(type,id){
  if(type==='invoice'||type==='quote'){
    const record=state.documents.find(row=>row.id===id&&row.kind===(type==='invoice'?'invoice':'quote'));
    if(record)return detailModal(record);
  }else if(type==='expense'){
    const record=(state.expenses||[]).find(row=>row.id===id);if(record)return expenseModal(expenseContext(),record);
  }else if(type==='tax'){
    const record=(state.taxRecords||[]).find(row=>row.id===id);if(record)return taxModal(expenseContext(),record);
  }
  toast('El registro ya no está disponible. Actualiza la previsión.',true);
}
function openModal(content,wide=false){disposeModalControls();modalCancel=null;previousFocus=document.activeElement;app.inert=true;modalRoot.innerHTML=`<div class="modal-backdrop"><section class="modal ${wide?'wide':''}" role="dialog" aria-modal="true" aria-label="Detalle de Orquivia">${content}</section></div>`;document.body.classList.add('modal-open');modalRoot.querySelectorAll('[data-close]').forEach(b=>b.onclick=()=>closeModal());modalRoot.querySelector('.modal-backdrop').onclick=e=>{if(e.target===e.currentTarget)closeModal()};mountConflictNotice();setTimeout(()=>modalRoot.querySelector('input,select,button')?.focus(),0)}
function closeModal(force=false){if(busy&&!force)return;if(!force&&modalCancel){const back=modalCancel;modalCancel=null;back();return}modalCancel=null;disposeModalControls();modalRoot.innerHTML='';app.inert=false;document.body.classList.remove('modal-open');editor=null;mountConflictNotice();previousFocus?.focus()}
document.addEventListener('keydown',e=>{if(!modalRoot.childElementCount)return;if(e.key==='Escape')closeModal();if(e.key==='Tab'){const nodes=[...modalRoot.querySelectorAll('button,input,select,textarea,a[href],[tabindex="0"]')].filter(n=>!n.disabled&&n.tabIndex>=0&&n.offsetParent!==null&&!n.closest('[hidden]'));if(!nodes.length)return;const first=nodes[0],last=nodes.at(-1);if(e.shiftKey&&document.activeElement===first){last.focus();e.preventDefault()}else if(!e.shiftKey&&document.activeElement===last){first.focus();e.preventDefault()}}});
function modalHeader(title,subtitle=''){return `<div class="modal-heading"><div><h2>${esc(title)}</h2>${subtitle?`<p>${esc(subtitle)}</p>`:''}</div><button class="icon-btn" data-close aria-label="Cerrar">${icon('close')}</button></div>`}
function confirmModal(title,message,cb){openModal(modalHeader(title)+`<p class="confirm-copy">${esc(message)}</p><div class="modal-actions"><button class="button secondary" data-close>Cancelar</button><button id="confirm-button" class="button primary">Continuar</button></div>`);modalRoot.querySelector('#confirm-button').onclick=cb}
function clientModal(client,{onSaved,onCancel,allowDelete=true}={}){openModal(modalHeader(client?'Editar cliente':'Nuevo cliente',onSaved?'Al guardar volverás a tu documento con este cliente seleccionado.':'Sus datos estarán disponibles al crear documentos.')+`<form id="client-form">${client?'<p class="field-hint">Los cambios se aplican a los borradores y presupuestos que siguen en preparación. Los documentos enviados y las facturas emitidas conservan los datos originales; el correo de facturación de las facturas aún preparadas puede actualizarse.</p>':''}<div class="form-grid">${field('Nombre / razón social','name',client?.name,'text','required')}${field('NIF / CIF','taxId',client?.taxId)}${field('Persona de contacto','contact',client?.contact)}${field('Correo de contacto','email',client?.email,'email')}${field('Correo de facturación (opcional)','billingEmail',client?.billingEmail,'email','maxlength="254"')}${field('Dirección completa','address',client?.address)}</div><div class="modal-actions">${client&&allowDelete?'<button type="button" class="text-button danger" id="delete-client">Eliminar cliente</button>':''}<button type="button" class="button secondary" data-close>Cancelar</button><button class="button primary">Guardar cliente</button></div></form>`);modalCancel=onCancel||null;
  modalRoot.querySelector('#client-form').onsubmit=async e=>{e.preventDefault();const c={...client,...Object.fromEntries(new FormData(e.target)),id:client?.id||crypto.randomUUID()};c.name=c.name.trim();c.email=c.email.trim();if(c.billingEmail?.trim())c.billingEmail=c.billingEmail.trim();else delete c.billingEmail;if(!c.name)return;if(await commit(s=>{if(client)s.clients=s.clients.map(v=>v.id===c.id?c:v);else s.clients.push(c)},'Cliente guardado.')){modalCancel=null;if(onSaved)onSaved(c);else closeModal()}};
  modalRoot.querySelector('#delete-client')?.addEventListener('click',()=>{if(state.documents.some(d=>d.clientId===client.id)||salesOrganization(state).projects.some(project=>project.clientId===client.id)){toast('Este cliente tiene documentos o proyectos asociados. Conserva su ficha.',true);return}confirmModal('Eliminar cliente',`Se eliminará la ficha de ${client.name}.`,async()=>{if(await commit(s=>s.clients=s.clients.filter(c=>c.id!==client.id),'Cliente eliminado.'))closeModal()})});
}
const addDays=(date,n)=>{const d=new Date(date+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+n);return d.toISOString().slice(0,10)};
function updateContract(s,id,checked){const doc=s.documents.find(d=>d.id===id);const projectId=doc.quoteId||doc.id;s.documents.filter(d=>d.id===projectId||d.quoteId===projectId).forEach(d=>d.contractReceived=checked);}
function documentModal(doc,kind='quote',prepared=null,preparedOrganization=null){
  if(!state.clients.length){clientModal(null,{onSaved:client=>documentModal(doc,kind,prepared?{...prepared,clientId:client.id}:null,preparedOrganization)});return}
  editor=structuredClone(prepared||doc||{id:crypto.randomUUID(),kind,number:'',clientId:preparedOrganization?.clientId||state.clients[0].id,date:todayISO(),dueDate:addDays(todayISO(),state.company.paymentTerms??30),contractExpectedDate:'',contractReceived:false,title:'',status:'draft',items:[{description:'',detail:'',quantity:1,price:0}],vat:state.company.vat??21,withholding:state.company.withholding??0,discount:0,notes:'',po:'',paymentMethod:'Transferencia bancaria'});
  const selected=editor; const invoice=editor.kind==='invoice';
  const fiscalLocked=doc?.kind==='invoice'&&doc.status!=='draft';
  const clientLocked=fiscalLocked||Boolean(doc?.kind==='quote'&&!['draft','ready'].includes(doc.status));
  const paymentChoice=typeof editor.paymentTermsText==='string'?'custom':String(documentPaymentTerms(editor,state.company));
  const paymentOptions=[...new Set([0,15,30,45,60,90,documentPaymentTerms(editor,state.company)])].sort((a,b)=>a-b).map(days=>[String(days),days===0?'Al contado / pago inmediato':paymentTermsLabel(days)]);
  paymentOptions.push(['custom','Condiciones personalizadas']);
  if(invoice&&!editor.billingEmail&&!prepared)editor.billingEmail=clientFor(editor).billingEmail||'';
  openModal(modalHeader(doc?'Editar '+docName(doc):invoice?'Nueva factura':'Nuevo presupuesto','Los importes y la vista previa se actualizan al escribir.')+`<form id="document-form"><div class="editor-layout"><div class="editor-fields"><div class="form-grid">${selectField('Tipo de documento','kind',[['quote','Presupuesto'],['invoice','Factura']],editor.kind)}${field('Número','number',editor.number,'text','readonly placeholder="Se asigna al emitir"')}<div>${selectField('Cliente','clientId',state.clients.map(c=>[c.id,c.name]),editor.clientId)}${clientLocked?'<p class="field-hint">Este documento conserva los datos originales del cliente. Puedes editar su ficha general para próximos documentos.</p>':''}</div><div class="internal-reference">${field('Referencia interna del trabajo (opcional)','title',editor.title)}<p class="field-hint">Sirve para encontrar el trabajo en el portal. No aparece en el PDF.</p></div>${field('Fecha de emisión','date',editor.date,'date','required')}${field(invoice?'Vencimiento de pago':'Válido hasta','dueDate',editor.dueDate,'date')}<div data-invoice-field ${invoice?'':'hidden'}>${field('PO / orden de pedido (opcional)','po',editor.po)}<p class="editor-help">La referencia que facilita el cliente para tramitar la factura.</p></div><div data-invoice-field ${invoice?'':'hidden'}>${field('Correo de facturación (opcional)','billingEmail',editor.billingEmail,'email','maxlength="254"')}<p class="editor-help">Puede ser distinto del contacto del presupuesto. Revisarás el mensaje antes de enviarlo.</p></div></div>${quoteOrganizationFields(state,{quoteId:editor.id,clientId:editor.clientId,kind:editor.kind})}<div class="section-label"><h3>Conceptos</h3><span>Importes sin impuestos</span></div><div id="line-items">${lineRows(editor.items)}</div><button class="text-button" id="add-line" type="button">${icon('plus')}Añadir concepto</button><div class="form-grid tax-fields">${field(invoice?'IVA (%)':'IVA al facturar (%)','vat',editor.vat,'number','min="0" max="100" step="0.01" required')}${field('Descuento (%)','discount',editor.discount,'number','min="0" max="100" step="0.01" required')}${field('Retención (%)','withholding',editor.withholding,'number','min="0" max="100" step="0.01" required')}${selectField('Método de pago','paymentMethod',[['Transferencia bancaria','Transferencia bancaria'],['Tarjeta','Tarjeta'],['Efectivo','Efectivo'],['Otro','Otro']],editor.paymentMethod)}</div><div class="form-grid payment-terms-fields">${selectField('Plazo de pago','paymentTermsChoice',paymentOptions,paymentChoice)}<div data-payment-terms-text ${paymentChoice==='custom'?'':'hidden'}><label class="field"><span>Condiciones de pago</span><textarea name="paymentTermsText" rows="2" maxlength="500" ${paymentChoice==='custom'?'required':''} placeholder="100 % a la aceptación de la propuesta">${esc(editor.paymentTermsText||'')}</textarea></label><p class="field-hint">Por ejemplo: 100 % el día de la visita. Este texto sustituye el plazo en días en el documento.</p></div></div><label class="field"><span>Comentarios y condiciones</span><textarea name="notes" rows="3" placeholder="Condiciones del servicio, alcance del proyecto…">${esc(editor.notes||'')}</textarea></label><details class="contract-followup" ${editor.contractExpectedDate||editor.contractReceived?'open':''}><summary>Seguimiento opcional de la aceptación o contrato</summary><p>Úsalo si esperas una confirmación o contrato. Solo controla un recordatorio; no cambia el presupuesto, su estado ni sus importes.</p>${field('Fecha prevista (opcional)','contractExpectedDate',editor.contractExpectedDate,'date')}<label class="checkbox-label"><input type="checkbox" name="contractReceived" ${editor.contractReceived?'checked':''}>Aceptación / contrato recibido</label></details><p class="field-hint">Al preparar un presupuesto se asigna su número y queda sin enviar. Las facturas se numeran al emitirlas y quedan preparadas para enviar; ambas series son independientes por año.</p>${doc?recordHistoryMarkup('document',doc.id,{includeMail:mailEnabled&&doc.status!=='draft'}):''}</div><div class="editor-preview"><div class="preview-label">${icon('quote')}VISTA PREVIA DEL DOCUMENTO</div><div id="live-preview">${documentPreview(editor)}</div></div></div><div class="modal-actions"><button class="button secondary" type="button" data-close>Cancelar</button>${doc&&doc.status!=='draft'?'':'<button class="button secondary" name="intent" value="draft">Guardar borrador</button>'}<button class="button primary" name="intent" value="issued">${icon('check')}${doc&&doc.status!=='draft'?'Guardar cambios':invoice?'Emitir factura':'Preparar presupuesto'}</button></div></form>`,true);
  editor=selected;const form=modalRoot.querySelector('#document-form');bindRecordHistory(modalRoot,expenseContext());if(doc||editor.quoteId)form.elements.kind.disabled=true;
  if(clientLocked)form.elements.clientId.disabled=true;
  if(fiscalLocked){for(const name of ['date','number','clientId','title','vat','discount','withholding','paymentMethod','paymentTermsChoice','paymentTermsText']){const input=form.elements[name];if(input.tagName==='SELECT')input.disabled=true;else input.readOnly=true;}form.querySelectorAll('[data-line]').forEach(v=>v.readOnly=true);form.querySelector('#add-line').disabled=true;form.querySelectorAll('[data-remove-line]').forEach(v=>v.disabled=true);}
  const sync=()=>{const f=new FormData(form);const oldClient=editor.clientId;Object.assign(editor,Object.fromEntries(f));applyPaymentTermsForm(editor,{choice:form.elements.paymentTermsChoice.value,text:form.elements.paymentTermsText.value},fiscalLocked?doc:null);if(oldClient!==editor.clientId){delete editor.clientSnapshot;editor.billingEmail=state.clients.find(c=>c.id===editor.clientId)?.billingEmail||'';form.elements.billingEmail.value=editor.billingEmail;}if(editor.kind!=='invoice'){delete editor.billingEmail;delete editor.deliveryStatus;}else if(editor.billingEmail?.trim())editor.billingEmail=editor.billingEmail.trim();else delete editor.billingEmail;for(const k of ['vat','discount','withholding'])editor[k]=Number(f.get(k));editor.contractReceived=f.has('contractReceived');editor.items=[...form.querySelectorAll('.line-row')].map(r=>({description:r.querySelector('[data-line="description"]').value,detail:r.querySelector('[data-line="detail"]').value,quantity:Number(r.querySelector('[data-line="quantity"]').value),price:Number(r.querySelector('[data-line="price"]').value)}));modalRoot.querySelector('#live-preview').innerHTML=documentPreview(editor)};
  const organization=bindQuoteOrganization(form,state,{getClientId:()=>form.elements.clientId.value});
  if(preparedOrganization)organization.restore(preparedOrganization);
  const openClientFromDocument=(source,editing)=>{
    sync();
    const saved=structuredClone(editor),previousClient=editing?state.clients.find(c=>c.id===source.value):null;
    if(editing&&!previousClient){toast('Selecciona un cliente para editarlo.',true);return;}
    let savedOrganization;
    try{savedOrganization=organization.read();}catch(error){toast(error.message,true);return;}
    clientModal(previousClient,{allowDelete:false,onSaved:client=>{
      const current=doc?state.documents.find(d=>d.id===doc.id):null;
      const resumed=resumeDocumentWithClient(saved,client,{previousClient,persistedDocument:current});
      documentModal(current||doc,resumed.kind,resumed,savedOrganization);
    },onCancel:()=>documentModal(doc?state.documents.find(d=>d.id===doc.id)||doc:null,saved.kind,saved,savedOrganization)});
  };
  enhanceModal(source=>openClientFromDocument(source,false),source=>openClientFromDocument(source,true));
  form.oninput=sync;
  const updatePaymentDate=()=>{if(editor.kind!=='invoice'||fiscalLocked||!form.elements.date.value)return;form.elements.dueDate.value=form.elements.paymentTermsChoice.value==='custom'?'':addDays(form.elements.date.value||editor.date,documentPaymentTerms(editor,state.company));};
  form.elements.paymentTermsChoice.onchange=()=>{const custom=form.elements.paymentTermsChoice.value==='custom';form.querySelector('[data-payment-terms-text]').hidden=!custom;form.elements.paymentTermsText.required=custom&&!fiscalLocked;sync();updatePaymentDate();sync();};
  form.elements.date.addEventListener('change',()=>{if(form.elements.paymentTermsChoice.value!=='custom'&&form.elements.date.value){sync();updatePaymentDate();sync();}});
  form.querySelector('[name="kind"]').onchange=()=>{sync();if(!doc){editor.number='';form.elements.number.value=editor.number;if(editor.kind==='quote'){editor.po='';form.elements.po.value='';}}if(!doc){if(editor.kind==='invoice')updatePaymentDate();else form.elements.dueDate.value=addDays(editor.date,state.company.paymentTerms??30);}form.querySelectorAll('[data-invoice-field]').forEach(field=>field.hidden=editor.kind!=='invoice');form.elements.vat.closest('label').querySelector('span').textContent=editor.kind==='invoice'?'IVA (%)':'IVA al facturar (%)';form.querySelector('[name="dueDate"]').closest('label').querySelector('span').textContent=editor.kind==='invoice'?'Vencimiento de pago':'Válido hasta';form.querySelector('[value="issued"]').innerHTML=icon('check')+(doc&&doc.status!=='draft'?'Guardar cambios':editor.kind==='invoice'?'Emitir factura':'Preparar presupuesto');sync()};
  const bindLines=()=>form.querySelectorAll('[data-remove-line]').forEach(b=>b.onclick=()=>{if(form.querySelectorAll('.line-row').length===1){toast('El documento debe tener al menos un concepto.');return}b.closest('.line-row').remove();sync()});bindLines();
  form.querySelector('#add-line').onclick=()=>{sync();editor.items.push({description:'',detail:'',quantity:1,price:0});form.querySelector('#line-items').innerHTML=lineRows(editor.items);bindLines();sync()};
  form.onsubmit=async e=>{
    e.preventDefault();sync();const submissionScope=operationScope(),issuing=e.submitter?.value==='issued',wasDraft=!doc||doc.status==='draft';
    const errors=validateDocument(editor);
    if(doc?.kind==='invoice'&&doc.clientId!==editor.clientId&&salesOrganization(state).invoiceLinks?.some(link=>link.invoiceId===doc.id)){
      errors.push('Desvincula la factura del proyecto antes de cambiar su cliente.');
    }
    if(doc&&editor.kind!==doc.kind)errors.push('Conserva el tipo del documento. Usa Convertir en factura para crear su factura vinculada.');
    if(doc?.kind==='invoice'&&doc.status!=='draft'&&!issuing)errors.push('Una factura emitida debe conservar su estado.');
    if(issuing){const c=doc?.companySnapshot||state.company,cli=clientFor(editor);
      if(!c.legalName||!c.taxId||!c.address)errors.push('Completa la razón social, NIF y dirección de tu empresa.');
      if(editor.kind==='invoice'&&(!cli.taxId||!cli.address))errors.push('Completa el NIF y dirección del cliente.');
      if(wasDraft&&!editor.dueDate)errors.push('Indica el vencimiento o la fecha de validez.');
    }
    if(errors.length){toast(errors.join(' '),true);return}
    const next=structuredClone(editor);
    let quoteSelection;
    try{quoteSelection=organization.read();}catch(error){toast(error.message,true);return;}
    next.status=wasDraft?'draft':doc.status;
    if(wasDraft)next.number='';
    if(mode!=='cloud'&&issuing&&wasDraft){next.number=nextNumber(next.kind,state.documents,Number(next.date.slice(0,4)));next.status=next.kind==='invoice'?'issued':'ready';if(next.kind==='invoice')next.deliveryStatus='ready';next.companySnapshot=structuredClone(state.company);next.clientSnapshot=structuredClone(state.clients.find(c=>c.id===next.clientId));}
    if(!await commit(s=>{const index=s.documents.findIndex(v=>v.id===next.id);if(index>=0)s.documents[index]=next;else s.documents.push(next);setQuoteOrganization(s,next.id,quoteSelection);updateContract(s,next.id,next.contractReceived)},issuing&&wasDraft&&mode==='cloud'?'Borrador guardado.':'Documento guardado.')||!submissionScope())return;
    if(next.kind==='invoice'&&doc?.billingEmail!==next.billingEmail)mailFeature?.forgetDraft(next.id);
    if(mode==='cloud'&&issuing&&wasDraft){
      busy=true;const activeBackend=backend,isCurrent=operationScope();
      await runScopedOperation(isCurrent,()=>activeBackend.issueDocument(next.id),{
        onSuccess:result=>{state=validateState(result.state);busy=false;render();closeModal();toast((next.kind==='quote'?'Presupuesto preparado: ':'Factura emitida: ')+result.documentNumber);if(next.kind==='invoice')detailModal(state.documents.find(d=>d.id===next.id));return true;},
        onError:err=>{busy=false;if(err.code==='VERSION_CONFLICT')captureWorkspaceConflict(state,{documentId:next.id});documentModal(state.documents.find(v=>v.id===next.id));toast('El borrador está guardado, pero no se ha emitido. '+err.message,true);return false;},
        onFinally:()=>{busy=false;},
      });
    }else closeModal();
  };
}
function lineRows(items){return items.map((v,i)=>`<div class="line-row"><div class="line-description"><span class="concept-label">Concepto / servicio</span><input data-line="description" value="${esc(v.description)}" placeholder="Concepto o servicio" required aria-label="Concepto ${i+1}"><textarea data-line="detail" placeholder="Descripción detallada (opcional)" rows="2" aria-label="Detalle ${i+1}">${esc(v.detail||'')}</textarea></div><label><span>Cantidad</span><input data-line="quantity" type="number" value="${v.quantity}" min="0.001" step="0.001" required></label><label><span>Precio (€)</span><input data-line="price" type="number" value="${v.price}" min="0" step="0.01" required></label><button type="button" class="icon-btn danger" data-remove-line aria-label="Quitar concepto ${i+1}">${icon('trash')}</button></div>`).join('')}
function documentPreview(d){return renderDocumentPreview(d,{company:d.companySnapshot||state.company,client:clientFor(d),logoUrl:documentLogo,demo:mode==='demo'})}
function detailModal(d){const invoice=d.kind==='invoice', payments=state.payments.filter(p=>p.documentId===d.id);openModal(modalHeader(docName(d),clientFor(d).name)+`<div class="detail-layout"><div class="detail-paper">${documentPreview(d)}</div><aside class="detail-sidebar">${d.importWarnings?.length?`<div class="import-warnings"><strong>Revisión del archivo importado</strong>${d.importWarnings.map(w=>`<p>${esc(w)}</p>`).join('')}</div>`:''}<div class="detail-state">${badge(d)}<h3>${money(documentAmounts(d).total)}</h3>${invoice?(d.paymentReviewNeeded?'<p>El cobro de esta factura necesita confirmación.</p>':`<p>Pendiente: <strong>${money(outstanding(d,state.payments))}</strong></p>`):''}</div><button class="button primary full" id="pdf-button">${icon('download')}Descargar PDF</button><button class="button secondary full" id="edit-document">${icon('edit')}Editar documento</button>${invoice&&d.status!=='draft'?invoiceDeliveryPanel(d,clientFor(d)):''}${d.quoteId?`<button type="button" class="text-button" id="view-source-quote">${icon('quote')}Ver presupuesto de origen</button>`:''}${invoice&&d.status!=='draft'&&outstanding(d,state.payments)>0?`<button class="button secondary full" id="record-payment">${icon('euro')}Registrar cobro</button>`:''}${!invoice&&d.status!=='rejected'?`<button class="button secondary full" id="convert-document">${icon('invoice')}Convertir en factura</button>`:''}${!invoice&&d.status!=='draft'?selectField('Estado del presupuesto','quote-status',[['ready','Preparado'],['sent','Enviado'],['accepted','Aceptado'],['rejected','Rechazado']],d.status):''}${invoice&&d.paymentReviewNeeded?'<button class="button secondary full" id="confirm-unpaid">Confirmar que sigue pendiente</button>':''}<div class="detail-box"><h4>${icon('clock')}Fechas de seguimiento</h4><p>${invoice?'Vencimiento':'Válido hasta'}<strong>${formatDate(d.dueDate)}</strong></p><p>Contrato previsto<strong>${formatDate(d.contractExpectedDate)}</strong></p><label class="checkbox-label"><input id="contract-check" type="checkbox" ${d.contractReceived?'checked':''}>Contrato recibido</label></div>${invoice?`<div class="detail-box"><h4>Historial de cobros</h4>${payments.map(p=>`<div class="payment-entry"><div><strong>${money(p.amount)}</strong><small>${formatDate(p.date)}</small><small>${esc(p.reference||'Sin referencia')}</small></div><button class="icon-btn danger" data-delete-payment="${esc(p.id)}" aria-label="Eliminar cobro">${icon('trash')}</button></div>`).join('')||'<p>Todavía no hay cobros registrados.</p>'}</div>`:''}${mailEnabled&&d.status!=='draft'?'':recordHistoryMarkup('document',d.id)}${d.status==='draft'?`<button class="text-button danger" id="delete-document">${icon('trash')}Eliminar borrador</button>`:''}</aside></div>${mailEnabled&&d.status!=='draft'?recordHistoryMarkup('document',d.id,{includeMail:true}):''}`,true);
  if(mailEnabled&&((invoice&&d.status!=='draft')||(!invoice&&['ready','sent'].includes(d.status)))){const button=document.createElement('button');button.className='button primary full';button.textContent=(invoice?invoiceDeliveryStatus(d)==='sent':d.status==='sent')?'Volver a enviar por correo':'Enviar por correo';button.onclick=()=>mailFeature.openComposer(d);modalRoot.querySelector('#pdf-button').after(button);}
  bindRecordHistory(modalRoot,expenseContext());modalRoot.querySelector('#pdf-button').onclick=async()=>{try{const {downloadPDF}=await import('./pdf.js');await downloadPDF(d.status==='draft'?{...d,clientSnapshot:clientFor(d)}:d,d.companySnapshot||state.company,clientFor(d),{logoUrl:documentLogo,demo:mode==='demo'});toast('PDF descargado.')}catch(e){toast('No se pudo generar el PDF: '+e.message,true)}};
  modalRoot.querySelector('#edit-document').onclick=()=>documentModal(d);
  modalRoot.querySelector('#view-source-quote')?.addEventListener('click',()=>{const quote=state.documents.find(v=>v.id===d.quoteId);if(quote)detailModal(quote);});
  modalRoot.querySelector('[name="invoice-delivery-status"]')?.addEventListener('change',async event=>{const value=event.target.value;if(await commit(s=>{const current=s.documents.find(v=>v.id===d.id);if(value==='unknown')delete current.deliveryStatus;else current.deliveryStatus=value;},'Estado de envío actualizado.'))detailModal(state.documents.find(v=>v.id===d.id));else detailModal(d);});
  const recipientForm=modalRoot.querySelector('#invoice-recipient-form');if(recipientForm)recipientForm.onsubmit=async event=>{event.preventDefault();const email=recipientForm.elements.billingEmail.value.trim(),candidate={...d};if(email)candidate.billingEmail=email;else delete candidate.billingEmail;const errors=validateDocument(candidate);if(errors.length){toast(errors.join(' '),true);return}if(await commit(s=>{const current=s.documents.find(v=>v.id===d.id);if(email)current.billingEmail=email;else delete current.billingEmail;},'Correo de facturación guardado.')){mailFeature?.forgetDraft(d.id);detailModal(state.documents.find(v=>v.id===d.id));}};
  modalRoot.querySelector('#confirm-unpaid')?.addEventListener('click',()=>confirmModal('Confirmar saldo pendiente','Confirma esta opción después de revisar tus registros de cobro. A partir de ahora la factura se incluirá en los vencimientos y en el saldo pendiente.',async()=>{if(await commit(s=>s.documents.find(v=>v.id===d.id).paymentReviewNeeded=false,'Estado del cobro confirmado.'))detailModal(state.documents.find(v=>v.id===d.id))}));

  modalRoot.querySelector('#record-payment')?.addEventListener('click',()=>paymentModal(d));
  modalRoot.querySelector('#convert-document')?.addEventListener('click',()=>{const existing=state.documents.find(v=>v.quoteId===d.id);if(existing){detailModal(existing);toast('Este presupuesto ya tiene una factura vinculada.');return}const next=createInvoiceFromQuote(d,state.documents,todayISO(),state.company);delete next.companySnapshot;delete next.clientSnapshot;for(const key of ['sourceMetadata','originalNumber','importWarnings','reviewRequired','paymentReviewNeeded'])delete next[key];next.number='';const billingEmail=state.clients.find(c=>c.id===next.clientId)?.billingEmail;if(billingEmail)next.billingEmail=billingEmail;else delete next.billingEmail;documentModal(null,'invoice',next)});
  modalRoot.querySelector('[name="quote-status"]')?.addEventListener('change',async e=>{const v=e.target.value;if(await commit(s=>s.documents.find(v=>v.id===d.id).status=v,'Estado actualizado.'))detailModal(state.documents.find(v=>v.id===d.id));else detailModal(d)});
  modalRoot.querySelector('#contract-check').onchange=async e=>{const checked=e.target.checked;if(await commit(s=>updateContract(s,d.id,checked),checked?'Contrato marcado como recibido.':'Contrato marcado como pendiente.'))detailModal(state.documents.find(v=>v.id===d.id));else detailModal(d)};
  enhanceModal();
  modalRoot.querySelectorAll('[data-delete-payment]').forEach(b=>b.onclick=()=>confirmModal('Eliminar registro de cobro','Se quitará el registro y se recalculará el saldo pendiente. Si tiene un movimiento conciliado, quedará pendiente de asociar.',async()=>{if(await commit(s=>{s.payments=s.payments.filter(p=>p.id!==b.dataset.deletePayment);syncInvoicePaymentStatus(s,d.id)},'Registro de cobro eliminado.'))detailModal(state.documents.find(v=>v.id===d.id))}));
  modalRoot.querySelector('#delete-document')?.addEventListener('click',()=>{if(payments.length){toast('Esta factura tiene cobros registrados. Elimina los registros de cobro antes de quitarla.',true);return}if(state.documents.some(v=>v.quoteId===d.id)){toast('Este presupuesto tiene una factura vinculada. Conserva el documento para mantener su historial.',true);return}confirmModal('Eliminar '+d.number,'Se eliminará este documento de tu espacio. Esta acción no puede deshacerse.',async()=>{if(await commit(s=>{s.documents=s.documents.filter(v=>v.id!==d.id);removeProjectRecordLink(s,d.kind,d.id)},'Documento eliminado.'))closeModal()})});
}
function syncInvoicePaymentStatus(workspace,id){
  const invoice=workspace.documents.find(row=>row.id===id);
  if(invoice&&['paid','partial','overdue'].includes(invoice.status))invoice.status=status({...invoice,paymentReviewNeeded:false},workspace.payments);
}
function paymentModal(d){const remaining=outstanding(d,state.payments);openModal(modalHeader('Registrar cobro',`${d.number} · Pendiente: ${money(remaining)}`)+`<form id="payment-form"><div class="form-grid">${field('Importe recibido (€)','amount',remaining,'number',`min="0.01" max="${remaining}" step="0.01" required`)}${field('Fecha del cobro','date',todayISO(),'date',`min="${d.date}" max="${todayISO()}" required`)}</div>${field('Referencia / nota','reference','','text','placeholder="Transferencia, anticipo, justificante…"')}<p class="field-hint">Confirma el importe recibido en tu cuenta antes de registrarlo. Puedes registrar cobros parciales.</p><div class="modal-actions"><button class="button secondary" type="button" data-close>Cancelar</button><button class="button primary">${icon('check')}Guardar cobro</button></div></form>`);enhanceModal();modalRoot.querySelector('#payment-form').onsubmit=async e=>{e.preventDefault();const f=new FormData(e.target),amount=Math.round(Number(f.get('amount'))*100)/100;if(!Number.isFinite(amount)||amount<=0||amount>outstanding(d,state.payments)||f.get('date')>todayISO()||f.get('date')<d.date){toast('Revisa el importe y la fecha del cobro.',true);return}const p={id:crypto.randomUUID(),documentId:d.id,amount,date:f.get('date'),reference:f.get('reference')};if(await commit(s=>{s.payments.push(p);s.documents.find(v=>v.id===d.id).paymentReviewNeeded=false;syncInvoicePaymentStatus(s,d.id)},'Cobro registrado.'))detailModal(state.documents.find(v=>v.id===d.id))}}
function download(content,name,type){const url=URL.createObjectURL(new Blob([content],{type})),a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000)}
function exportCSV(){const cell=v=>{let text=String(v??'');if(/^[=+\-@\t\r]/.test(text))text="'"+text;return '"'+text.replaceAll('"','""')+'"'};const kind=page==='invoices'?'invoice':'quote';const rows=[['Número','Tipo','Cliente','Emisión','Vencimiento','Base','IVA','Total','Cobrado','Pendiente','Estado de cobro / presupuesto','Estado de envío','Correo de facturación','Observaciones de IVA'],...state.documents.filter(d=>d.kind===kind).map(d=>{const t=documentAmounts(d);return[d.number,d.kind==='invoice'?'Factura':'Presupuesto',clientFor(d).name,d.date,d.dueDate,t.base,d.kind==='invoice'?t.vatAmount:'',t.total,d.kind==='invoice'&&!d.paymentReviewNeeded?paidAmount(d,state.payments):'',d.kind==='invoice'&&!d.paymentReviewNeeded?outstanding(d,state.payments):'',statusLabels[status(d,state.payments)],d.kind==='invoice'?invoiceDeliveryLabel(d):'',d.kind==='invoice'?(d.billingEmail||clientFor(d).billingEmail||clientFor(d).email||''):'',d.kind==='quote'?'IVA no incluido':'']})];download('\uFEFF'+rows.map(r=>r.map(cell).join(';')).join('\r\n'),`orquivia-${page}-${todayISO()}.csv`,'text/csv;charset=utf-8')}
function loginModal(){lockPrivate()}

function resetPersonal(){
  mailFeature?.reset();
  personalBindingCleanup?.();personalBindingCleanup=null;if(personalPhotoUrl)URL.revokeObjectURL(personalPhotoUrl);
  personalPhotoUrl='';personalProfile=defaultPersonalProfile();personalLoading=false;personalError='';personalBusy=false;
  personalDevice={capability:pushCapability(),ready:false,active:false,config:null};
}
async function loadPersonal(){
  const accountId=user?.id,activeBackend=backend,capturedMode=mode;
  personalLoading=true;personalError='';if(page==='personal')render();
  try{
    const profile=mode==='cloud'?await activeBackend.personal.loadProfile():JSON.parse(localStore.getItem(storageKey+'.profile')||'null')||defaultPersonalProfile();
    if(mode!==capturedMode||user?.id!==accountId||backend!==activeBackend)return;
    personalProfile=profile;
    if(profile.avatar&&mode==='cloud')try{
      const blob=await activeBackend.personal.downloadAvatar(profile.avatar);
      if(mode!==capturedMode||user?.id!==accountId||backend!==activeBackend)return;
      if(personalPhotoUrl)URL.revokeObjectURL(personalPhotoUrl);personalPhotoUrl=URL.createObjectURL(blob);
    }catch{if(mode!==capturedMode||user?.id!==accountId||backend!==activeBackend)return;toast('Tu perfil está cargado, pero no se pudo abrir la foto.',true)}
    await refreshPersonalDevice({renderResult:false});
    if(mode!==capturedMode||user?.id!==accountId||backend!==activeBackend)return;
    personalLoading=false;if(!modalRoot.childElementCount)render();
  }catch(error){
    if(mode!==capturedMode||user?.id!==accountId||backend!==activeBackend)return;
    personalLoading=false;personalError=error.message;if(page==='personal')render();
  }
}
async function refreshPersonalDevice({renderResult=true}={}){
  const accountId=user?.id,activeBackend=backend;personalDevice.capability=pushCapability();
  if(mode!=='cloud')return;
  try{
    const config=await activeBackend.personal.getPushConfig(),subscription=await devicePushSubscription();
    const registrations=subscription?await activeBackend.personal.subscriptions():[];
    if(mode!=='cloud'||user?.id!==accountId||backend!==activeBackend)return;
    personalDevice={capability:pushCapability(),config,checked:true,ready:Boolean(config?.publicKey&&config.configured),active:Boolean(subscription&&registrations.some(r=>r.endpoint===subscription.endpoint))};
  }catch(error){if(mode!=='cloud'||user?.id!==accountId)return;personalDevice={capability:pushCapability(),checked:true,ready:false,active:false,config:null,error:error.message}}
  if(renderResult&&page==='personal'&&!personalBusy&&!modalRoot.childElementCount)render();
}
async function savePersonal(next,{file,removePhoto=false}={}){
  if(mode==='locked')throw new Error('Entra de nuevo para guardar tu perfil.');
  if(personalBusy)throw new Error('Espera a que termine el guardado.');
  if(personalLoading||personalError)throw new Error('Carga tu perfil antes de guardar.');
  const accountId=user?.id,activeBackend=backend,capturedMode=mode,oldAvatar=personalProfile.avatar;
  const candidate=validateProfile(next);let uploaded=null,saved=false;personalBusy=true;
  try{
    if(removePhoto)candidate.avatar=null;
    if(file&&mode==='cloud'){uploaded=await activeBackend.personal.uploadAvatar(file);candidate.avatar=uploaded}
    if(mode!==capturedMode||user?.id!==accountId||backend!==activeBackend)throw new Error('La sesión cambió. Vuelve a entrar para guardar tu perfil.');
    const result=mode==='cloud'?await activeBackend.personal.saveProfile(candidate):candidate;saved=true;
    if(mode!==capturedMode||user?.id!==accountId||backend!==activeBackend)throw new Error('La sesión cambió. Vuelve a entrar para ver tu perfil.');
    personalProfile=result;
    if(mode!=='cloud')localStore.setItem(storageKey+'.profile',JSON.stringify({...result,avatar:null}));
    if(file||removePhoto){if(personalPhotoUrl)URL.revokeObjectURL(personalPhotoUrl);personalPhotoUrl=file?URL.createObjectURL(file):''}
    if(oldAvatar&&(uploaded||removePhoto)&&mode==='cloud')try{await activeBackend.personal.deleteAvatar(oldAvatar)}catch{toast('El perfil se guardó; la foto anterior queda privada y pendiente de limpiar.',true)}
    toast('Tus preferencias y perfil se han guardado.');render();
  }catch(error){if(uploaded&&!saved)try{await activeBackend.personal.deleteAvatar(uploaded)}catch{}throw error}
  finally{personalBusy=false}
}
async function enablePersonalPush(draft=personalProfile,photoOptions={}){
  if(mode!=='cloud'||personalLoading||personalError)throw new Error('Entra en tu cuenta para activar este dispositivo.');
  if(!personalDevice.ready)throw new Error('El servicio de avisos todavía no está preparado.');
  const accountId=user.id,activeBackend=backend;
  const assertOwner=()=>{if(mode!=='cloud'||user?.id!==accountId||backend!==activeBackend)throw new Error('La sesión cambió. Entra de nuevo antes de activar los avisos.');};
  await enableDevicePush({backend:{savePushSubscription:subscription=>{assertOwner();return activeBackend.personal.savePushSubscription(subscription)}},publicKey:personalDevice.config.publicKey});
  assertOwner();
  await savePersonal({...draft,notifications:{...draft.notifications,enabled:true}},photoOptions);
  await refreshPersonalDevice();toast('Este dispositivo recibirá avisos según tus preferencias.');
}
async function disablePersonalPush(){await disableDevicePush({backend:backend.personal});await refreshPersonalDevice({renderResult:false});toast('Avisos desactivados en este dispositivo.');}
function personalContext(){return {getProfile:()=>personalProfile,getDevice:()=>personalDevice,name:()=>profileName(personalProfile,user,mode),save:savePersonal,toast,enablePush:enablePersonalPush,disablePush:disablePersonalPush}}
registerPWA({onOpenAlerts:()=>{if(mode==='locked')pendingAlertView=true;else navTo('reminders')}}).catch(()=>{});

for(const event of ['pointerdown','keydown','touchstart'])document.addEventListener(event,()=>{
  const now=Date.now();
  if(mode==='cloud'&&sessionShouldLock({lastActivityAt,now}))return;
  lastActivityAt=now;if(mode==='cloud')writeActivityTime(sessionStorage,user.id,lastActivityAt);
},{passive:true});
setInterval(async()=>{
  if(mode!=='cloud')return;
  if(sessionShouldLock({lastActivityAt})){try{await backend.signOut()}finally{lockPrivate('La sesión se cerró tras 30 minutos sin actividad.')}return}
  try{await backend.refreshAccess()}catch(e){if(['ACCESS_REVOKED','MFA_REQUIRED','MEMBERSHIP_REQUIRED','AUTH_REQUIRED','AUTH_ERROR','AUTH_CHANGED'].includes(e.code))lockPrivate(e.message)}
},30000);
setInterval(()=>{if(mode!=='locked'&&!['personal','forecast','scenarios'].includes(page)&&!modalRoot.childElementCount&&!document.querySelector('[data-receipt-viewer]')&&!busy&&!personalBusy&&!document.activeElement?.closest('input,textarea,select,[role="combobox"]')&&!app.querySelector('[role="combobox"][aria-expanded="true"]')){render()}},60000);
if(window.top!==window.self){app.textContent='Abre Orquivia directamente en su página para iniciar sesión.';}
else if(publicConfigIsValid(config)){
  connectBackend();lockPrivate(passwordRecoveryCallback?.error||'',{restoring:!passwordRecoveryCallback?.error});
  if(passwordRecoveryCallback?.credentials){
    const credentials=passwordRecoveryCallback.credentials;passwordRecoveryCallback=null;
    await accessUI.recover(credentials);
  }else if(passwordRecoveryCallback?.error){
    passwordRecoveryCallback=null;
  }else if(backend.hasPasswordRecovery()){
    await accessUI.recover();
  }else await accessUI.resume();
}else if(production){lockPrivate();}
else{
  mode=demoAllowed?'demo':'local';state=loadDemo();
  if(!demoAllowed&&!localStore.getItem(storageKey))try{
    const res=await fetch('/__local-import',{cache:'no-store'});
    if(res.ok){state=validateState(await res.json());localStore.setItem(storageKey,JSON.stringify(state));}
  }catch(e){toast('No se pudo preparar la importación local: '+e.message,true)}
  restoreNavigation();render();loadPersonal();
}
