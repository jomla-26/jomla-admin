/**
 * عميل الواجهة البرمجية المشترك بين تطبيقات جملة الأربعة.
 * يتولى: حفظ التوكن، إرسال الطلبات، وتوحيد رسائل الخطأ العربية.
 */

const BASE_URL = import.meta.env?.VITE_API_URL || "/api";
const TOKEN_KEY = "jomla_token";
const ACTOR_KEY = "jomla_actor";

// الخادم صار يرجّع 200 صف افتراضيًا للقوائم الكبيرة (حد أقصى 1000، والطلبيات 500).
// الشاشات اللي تتوقع القائمة كاملة تطلب الحد الأقصى هنا — وأي شاشة تقدر تمرّر limit خاص بها.
const FULL_LIST = 1000;
const FULL_ORDERS = 500;

/* ----------------------------- الجلسة ----------------------------- */

export const session = {
  get token() {
    try { return localStorage.getItem(TOKEN_KEY); } catch { return null; }
  },
  get actor() {
    try { return JSON.parse(localStorage.getItem(ACTOR_KEY) || "null"); } catch { return null; }
  },
  save(token, actor) {
    try {
      localStorage.setItem(TOKEN_KEY, token);
      localStorage.setItem(ACTOR_KEY, JSON.stringify(actor));
    } catch { /* التخزين غير متاح */ }
  },
  clear() {
    try {
      localStorage.removeItem(TOKEN_KEY);
      localStorage.removeItem(ACTOR_KEY);
    } catch { /* تجاهل */ }
  },
};

/** خطأ قادم من الواجهة البرمجية برسالة عربية جاهزة للعرض */
export class ApiError extends Error {
  constructor(status, message, details = null) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

/** يُستدعى عند انتهاء الجلسة ليعيد التطبيق لشاشة الدخول */
let onUnauthorized = () => {};
export const setUnauthorizedHandler = (fn) => { onUnauthorized = fn; };

/* ---------------- إيقاف الحساب / عدم تفعيله (403) ----------------
   الخادم يرد 403 برمز ACCOUNT_BLOCKED لما يكون الحساب موقوف أو بانتظار الاعتماد أو الموظف معطّل.
   هذا مختلف عن 403 "ما عندك صلاحية" (ما نطلّع المستخدم منها). */
const BLOCKED_MSG_RE = /(تم إيقاف هذا الحساب|حسابك غير مفعّل|حسابك لم يُعتمد|هذا الحساب غير متاح)/;

// مسارات الدخول العامة: 401/403 فيها معناها "بيانات غلط" مو "انتهت الجلسة"
const PUBLIC_AUTH = /^\/auth\/(otp|password\/(login|login-code|recover|forgot|reset-with-otp)|passkey\/login)/;

function showLogoutNotice(message) {
  try {
    if (typeof document === "undefined") return;
    document.getElementById("jomla-logout-notice")?.remove();
    const el = document.createElement("div");
    el.id = "jomla-logout-notice";
    el.setAttribute("role", "alert");
    el.dir = "rtl";
    el.textContent = message;
    el.style.cssText = "position:fixed;top:12px;left:12px;right:12px;z-index:99999;max-width:520px;margin:0 auto;"
      + "padding:14px 16px;border-radius:12px;background:#7a1f1f;color:#fff;font:600 15px/1.6 Tajawal,Cairo,sans-serif;"
      + "text-align:center;box-shadow:0 6px 24px rgba(0,0,0,.25);cursor:pointer";
    el.onclick = () => el.remove();
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 12000);
  } catch { /* تجاهل */ }
}

/** true لو الرد 403 بسبب إيقاف/عدم تفعيل الحساب (مو نقص صلاحية، ومو أخطاء شاشة الدخول) */
export function isAccountBlocked(status, payload, path = "") {
  if (status !== 403) return false;
  if (payload?.code === "ACCOUNT_BLOCKED") return true;
  return !PUBLIC_AUTH.test(String(path)) && BLOCKED_MSG_RE.test(payload?.error || "");
}

/**
 * للمساعدات التي تستدعي fetch مباشرة (خارج request): تعالج 401 وإيقاف الحساب بنفس منطق request().
 * تمسح الجلسة، ترجّع التطبيق لشاشة الدخول، وتعرض الرسالة الواضحة، ثم ترمي ApiError.
 */
export function guardAuthFailure(status, payload, path = "") {
  if (status === 401 && !PUBLIC_AUTH.test(String(path))) {
    session.clear();
    onUnauthorized();
    throw new ApiError(401, "انتهت الجلسة، يرجى تسجيل الدخول من جديد");
  }
  if (isAccountBlocked(status, payload, path)) {
    const msg = payload?.error || "تم إيقاف هذا الحساب، يرجى التواصل مع الدعم الفني";
    session.clear();
    onUnauthorized();
    showLogoutNotice(msg);
    throw new ApiError(403, msg);
  }
}

// لما الـ API يرجّع رمز دخول مؤقت (فتح حساب / اعتماده) نطلعه للمدير في نافذة ليعطيه لصاحب الحساب
function announceLoginCode(r) {
  if (r && r.loginCode) {
    try { window.dispatchEvent(new CustomEvent("jomla-login-code", { detail: { code: r.loginCode, name: r.business_name || r.name, phone: r.phone } })); } catch { /* تجاهل */ }
  }
  return r;
}

async function request(path, { method = "GET", body, params, signal } = {}) {
  const url = new URL(`${BASE_URL}${path}`, window.location.origin);
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, v);
    }
  }

  const headers = { "Content-Type": "application/json" };
  if (session.token) headers.Authorization = `Bearer ${session.token}`;

  let res;
  try {
    res = await fetch(url, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
      signal,
    });
  } catch (err) {
    if (err.name === "AbortError") throw err;
    throw new ApiError(0, "تعذّر الاتصال بالخادم، تحقق من الإنترنت");
  }

  if (res.status === 401 && !PUBLIC_AUTH.test(path)) {
    session.clear();
    onUnauthorized();
    throw new ApiError(401, "انتهت الجلسة، يرجى تسجيل الدخول من جديد");
  }

  if (res.status === 204) return null;

  const payload = await res.json().catch(() => ({}));
  guardAuthFailure(res.status, payload, path);
  if (!res.ok) {
    const apiErr = new ApiError(res.status, payload.error || "حدث خطأ غير متوقع", payload.details);
    apiErr.code = payload.code ?? null;
    throw apiErr;
  }
  return payload;
}

/* ---------------------------- المسارات ---------------------------- */

export const api = {
  /* المصادقة */
  requestOtp: (accountType, phone) =>
    request("/auth/otp/request", { method: "POST", body: { accountType, phone } }),

  verifyOtp: async (accountType, phone, otp) => {
    const data = await request("/auth/otp/verify", {
      method: "POST", body: { accountType, phone, otp },
    });
    session.save(data.token, data.actor);
    return data;
  },

  passwordLogin: async (accountType, phone, password) => {
    const data = await request("/auth/password/login", { method: "POST", body: { accountType, phone, password } });
    session.save(data.token, data.actor);
    return data;
  },
  codeLogin: async (accountType, phone, code) => {
    const data = await request("/auth/password/login-code", { method: "POST", body: { accountType, phone, code } });
    session.save(data.token, data.actor);
    return data;
  },
  recoverLogin: async (phone, recoveryCode, newPassword) => {
    const data = await request("/auth/password/recover", { method: "POST", body: { phone, recoveryCode, newPassword } });
    session.save(data.token, data.actor);
    return data;
  },
  setPassword: (body) => request("/auth/password/set", { method: "POST", body }),
  newRecoveryCode: (currentPassword) => request("/auth/password/new-recovery-code", { method: "POST", body: { currentPassword } }),
  passkeyRegisterOptions: () => request("/auth/passkey/register/options", { method: "POST", body: {} }),
  passkeyRegisterVerify: (body) => request("/auth/passkey/register/verify", { method: "POST", body }),
  passkeyLoginOptions: () => request("/auth/passkey/login/options", { method: "POST", body: {} }),
  passkeyLoginVerify: async (body) => {
    const data = await request("/auth/passkey/login/verify", { method: "POST", body });
    session.save(data.token, data.actor);
    return data;
  },
  passkeys: () => request("/auth/passkeys"),
  deletePasskey: (id) => request(`/auth/passkeys/${id}/delete`, { method: "POST", body: {} }),
  sessions: () => request("/auth/sessions"),
  revokeSession: async (id) => { const r = await request(`/auth/sessions/${id}/revoke`, { method: "POST", body: {} }); if (r?.self) session.clear(); return r; },
  logoutAll: async () => { await request("/auth/password/logout-all", { method: "POST", body: {} }); session.clear(); },
  resetWithOtp: async (accountType, phone, otp, newPassword) => {
    const data = await request("/auth/password/reset-with-otp", { method: "POST", body: { accountType, phone, otp, newPassword } });
    session.save(data.token, data.actor);
    return data;
  },
  forgotPassword: (accountType, phone, reason) => request("/auth/password/forgot", { method: "POST", body: { accountType, phone, reason } }),
  passwordRequests: () => request("/auth/password/requests"),
  dismissPasswordRequest: (id) => request(`/auth/password/requests/${id}/dismiss`, { method: "POST", body: {} }),
  issueLoginCode: (body) => request("/auth/password/issue-code", { method: "POST", body }),

  me: () => request("/auth/me"),
    logout: () => session.clear(),
  registerAccount: (kind, body) => request(`/accounts/${kind}/register`, { method: "POST", body }),

  /* الكتالوج */
  sections: (params) => request("/catalog/sections", { params }),
  createSection: (body) => request("/catalog/sections", { method: "POST", body }),
  updateSection: (id, body) => request(`/catalog/sections/${id}`, { method: "PATCH", body }),
  suppliers: () => request("/catalog/suppliers"),
  products: (params) => request("/catalog/products", { params }),
  trackingDrivers: (signal) => request("/tracking/drivers", { signal }),
  lowStock: (params, signal) => request("/catalog/low-stock", { params, signal }),
  createProduct: (body) => request("/catalog/products", { method: "POST", body }),
  updateProduct: (id, body) => request(`/catalog/products/${id}`, { method: "PATCH", body }),
  deleteProduct: (id) => request(`/catalog/products/${id}`, { method: "DELETE" }),
  approveProduct: (id, body) => request(`/catalog/products/${id}/approval`, { method: "PATCH", body }),
  productHistory: (productId) => request(`/catalog/products/${productId}/history`),
  productVariants: (productId) => request(`/catalog/products/${productId}/variants`),
  createProductVariant: (productId, body) => request(`/catalog/products/${productId}/variants`, { method: "POST", body }),
  updateProductVariant: (id, body) => request(`/catalog/product-variants/${id}`, { method: "PATCH", body }),
  adjustVariantStock: (id, body) => request(`/catalog/product-variants/${id}/adjust-stock`, { method: "POST", body }),
  deleteProductVariant: (id) => request(`/catalog/product-variants/${id}`, { method: "DELETE" }),
  productMovement: (id, params) => request(`/catalog/products/${id}/movement`, { params }),
  // from/to (اختياريان) يتغلّبان على period في الخادم
  salesReport: (period, params) => request("/catalog/products/me/report", { params: { period, ...params } }),
  inventoryReport: (params) => request("/catalog/inventory-report", { params }),
  importProducts: (rows, supplierId) => request("/catalog/products/import", { method: "POST", body: { rows, supplierId } }),
  confirmNewImports: (rows, supplierId) => request("/catalog/products/import/confirm-new", { method: "POST", body: { rows, supplierId } }),
  createStockVoucher: (body) => request("/catalog/stock-vouchers", { method: "POST", body }),
  stockVouchers: (params) => request("/catalog/stock-vouchers", { params }),
  stockVoucher: (id) => request(`/catalog/stock-vouchers/${id}`),
  addStockMovement: (productId, body) => request(`/catalog/products/${productId}/stock-movements`, { method: "POST", body }),
  stockHistory: (productId, params) => request(`/catalog/products/${productId}/stock-movements`, { params }),
  stockMovements: (params) => request("/catalog/stock-movements", { params }),

  /* الطلبيات */
  createOrder: (body) => request("/orders", { method: "POST", body }),
  orders: (params) => request("/orders", { params: { limit: FULL_ORDERS, ...params } }),
  order: (id) => request(`/orders/${id}`),
  approveOrder: (id, body = {}) => request(`/orders/${id}/approve`, { method: "POST", body }),
  confirmOrderTransfer: (id, amount) => request(`/orders/${id}/confirm-transfer`, { method: "POST", body: { amount } }),
  setRemainingCollector: (id, supplierId) =>
    request(`/orders/${id}/remaining-collector`, { method: "POST", body: { supplierId } }),
  rejectOrder: (id, body) => request(`/orders/${id}/reject`, { method: "POST", body }),
  addOrderNote: (id, note) => request(`/orders/${id}/notes`, { method: "POST", body: { note } }),
  setOrderStatus: (id, body) => request(`/orders/${id}/status`, { method: "PATCH", body }),
  setAvailability: (osId, body) =>
    request(`/orders/supplier-parts/${osId}/availability`, { method: "POST", body }),
  resolveShortage: (id, body) => request(`/orders/shortages/${id}/resolve`, { method: "POST", body }),
  reassignDriver: (id, driverId, reason) =>
    request(`/orders/${id}/reassign-driver`, { method: "POST", body: { driverId, reason: reason || undefined } }),
  assignDriver: (id, driverId) =>
    request(`/orders/${id}/assign-driver`, { method: "POST", body: { driverId } }),
  startDelivery: (id) => request(`/orders/${id}/start-delivery`, { method: "POST" }),
  deliverOrder: (id, collected) =>
    request(`/orders/${id}/deliver`, { method: "POST", body: { collected } }),
  confirmPickup: (osId, paymentReceived) =>
    request(`/orders/supplier-parts/${osId}/pickup-confirm`, { method: "POST", body: { paymentReceived } }),
  markSupplierPartReady: (osId) =>
    request(`/orders/supplier-parts/${osId}/mark-ready`, { method: "POST" }),
  setOrderSupplierCommissionRate: (osId, commissionRate) =>
    request(`/orders/order-suppliers/${osId}/commission-rate`, { method: "PATCH", body: { commissionRate } }),
  bulkOrderStatus: (body) => request("/orders/bulk-status", { method: "PATCH", body }),
  changeFulfillment: (id, body) => request(`/orders/${id}/fulfillment`, { method: "PATCH", body }),
  updateDeliveryFee: (id, body) => request(`/orders/${id}/delivery-fee`, { method: "PATCH", body }),
  adminCreateOrder: (body) => request("/orders/admin-create", { method: "POST", body }),
  addOrderItem: (orderId, body) => request(`/orders/${orderId}/items`, { method: "POST", body }),
  updateOrderItem: (orderId, itemId, body) => request(`/orders/${orderId}/items/${itemId}`, { method: "PATCH", body }),
  removeOrderItem: (orderId, itemId) => request(`/orders/${orderId}/items/${itemId}`, { method: "DELETE" }),

  /* المالية */

vouchers: (params) => request("/finance/vouchers", { params: { limit: FULL_LIST, ...params } }),
  createVoucher: (body) => request("/finance/vouchers", { method: "POST", body }),
  decideVoucher: (id, body) => request(`/finance/vouchers/${id}/decide`, { method: "POST", body }),
  transfers: (body) => request("/finance/transfers", { method: "POST", body }),
  // قائمة التحويلات بين الخزائن (from/to) — قد لا يتوفر في الخادم (404)
  transfersList: (params) => request("/finance/transfers", { params }),
  // كشف حركة خزينة واحدة (from/to) — قد لا يتوفر في الخادم (404)
  treasuryStatement: (code, params) => request(`/finance/treasuries/${encodeURIComponent(code)}/statement`, { params }),
  treasuries: () => request("/finance/treasuries"),
  // declaredAmount = 0 مسموح (المندوب ما سلّم شي) — لازم يوصل للخادم كـ 0 مش يُحذف
  settleDriver: (id, declaredAmount) => request(`/finance/drivers/${id}/settle`, { method: "POST", body: declaredAmount == null ? {} : { declaredAmount } }),
  driversCash: () => request("/finance/drivers/cash"),
  giveDriverFloat: (id, body) => request(`/finance/drivers/${id}/float`, { method: "POST", body }),
  returnDriverFloat: (id, body) => request(`/finance/drivers/${id}/return-float`, { method: "POST", body }),
  driverWallet: (id) => request(`/finance/drivers/${id}/wallet`),
  driverWalletTransactions: (id, params) => request(`/finance/drivers/${id}/wallet/transactions`, { params }),
  employeeWallets: () => request("/finance/employees/wallets"),
  paySalary: (body) => request("/finance/salaries", { method: "POST", body }),
  // from/to: مع from يرجّع الخادم أول صف "رصيد سابق" (is_opening)
  customerLedger: (id, params) => request(`/finance/ledger/customer/${id}`, { params }),
  supplierLedger: (id, params) => request(`/finance/ledger/supplier/${id}`, { params }),
  customerBalances: () => request("/finance/balances/customers", { params: { limit: FULL_LIST } }),
  supplierBalances: () => request("/finance/balances/suppliers", { params: { limit: FULL_LIST } }),
  voucherData: (id) => request(`/finance/vouchers/me/${id}`),
  myVouchers: (params) => request("/finance/vouchers/mine", { params: { limit: FULL_LIST, ...params } }),
  expenses: (params) => request("/finance/expenses", { params }),
  expensesSummary: (params) => request("/finance/expenses/summary", { params }),
  createExpense: (body) => request("/finance/expenses", { method: "POST", body }),
  profitReport: (params) => request("/finance/profit-report", { params }),

  /* الموظفون */
  employees: (params) => request("/employees", { params: { limit: FULL_LIST, ...params } }),
  employeeRoles: () => request("/employees/roles"),
  createEmployee: (body) => request("/employees", { method: "POST", body }).then(announceLoginCode),
  updateEmployee: (id, body) => request(`/employees/${id}`, { method: "PATCH", body }),
  deleteEmployee: (id) => request(`/employees/${id}`, { method: "DELETE" }),
  employeePermissions: (id) => request(`/employees/${id}/permissions`),
  updateEmployeePermissions: (id, body) => request(`/employees/${id}/permissions`, { method: "PATCH", body }),
  employeeSectionScope: (id) => request(`/employees/${id}/section-scope`),
  updateEmployeeSectionScope: (id, body) => request(`/employees/${id}/section-scope`, { method: "PATCH", body }),

  /* الحسابات (عملاء وموردون) */
  accounts: (kind, params) => request(`/accounts/${kind}`, { params: { limit: FULL_LIST, ...params } }),
  account: (kind, id) => request(`/accounts/${kind}/${id}`),
  createAccount: (kind, body) => request(`/accounts/${kind}`, { method: "POST", body }).then(announceLoginCode),
  updateAccount: (kind, id, body) => request(`/accounts/${kind}/${id}`, { method: "PATCH", body }),
  deleteAccount: (kind, id) => request(`/accounts/${kind}/${id}`, { method: "DELETE" }),
  // commissionRate: إجبارية عند اعتماد مورد جديد (يحددها المعتمِد بصلاحية العمولة)
  approveAccount: (kind, id, sectionIds = [], commissionRate) =>
    request(`/accounts/${kind}/${id}/approve`, {
      method: "POST",
      body: commissionRate === undefined ? { sectionIds } : { sectionIds, commissionRate },
    }).then(announceLoginCode),
  rejectAccount: (kind, id) => request(`/accounts/${kind}/${id}/reject`, { method: "POST" }),
  setAccountSections: (kind, id, sectionIds) =>
    request(`/accounts/${kind}/${id}/sections`, { method: "PATCH", body: { sectionIds } }),
  setCustomerCredit: (id, body) => request(`/accounts/customer/${id}/credit`, { method: "PATCH", body }),
  setSupplierCommissionRate: (id, commissionRate) =>
    request(`/accounts/supplier/${id}/commission-rate`, { method: "PATCH", body: { commissionRate } }),
  auditLogs: (params) => request("/accounts/audit/logs", { params: { limit: 500, ...params } }),

  /* إعدادات التوصيل */
  deliveryZones: () => request("/delivery/zones"),
  createDeliveryZone: (body) => request("/delivery/zones", { method: "POST", body }),
  updateDeliveryZone: (id, body) => request(`/delivery/zones/${id}`, { method: "PATCH", body }),
  vehicleTypes: () => request("/delivery/vehicle-types"),
  createVehicleType: (body) => request("/delivery/vehicle-types", { method: "POST", body }),
  updateVehicleType: (id, body) => request(`/delivery/vehicle-types/${id}`, { method: "PATCH", body }),
  deliveryRates: () => request("/delivery/rates"),
  setDeliveryRate: (body) => request("/delivery/rates", { method: "POST", body }),
  deliverySettings: () => request("/delivery/settings"),
  updateDeliverySettings: (body) => request("/delivery/settings", { method: "PATCH", body }),

  /* الأسعار الخاصة */
  priceRules: (productId) => request(`/catalog/products/${productId}/price-rules`),
  createPriceRule: (productId, body) => request(`/catalog/products/${productId}/price-rules`, { method: "POST", body }),
  togglePriceRule: (id, isActive) => request(`/catalog/price-rules/${id}`, { method: "PATCH", body: { isActive } }),

  /* النواقص */
  proposeShortage: (id, body) => request(`/orders/shortages/${id}/propose`, { method: "POST", body }),
  systemErrors: (signal) => request("/system/errors", { signal }),
  resolveSystemError: (id) => request(`/system/errors/${id}/resolve`, { method: "POST" }),
  resolveAllSystemErrors: () => request("/system/errors/resolve-all", { method: "POST" }),
  restockShortage: (id, body) => request(`/orders/shortages/${id}/restock`, { method: "POST", body }),
  orderShortages: (orderId) => request(`/orders/${orderId}/shortages`),
  resolveShortageFull: (id, body) => request(`/orders/shortages/${id}/resolve`, { method: "POST", body }),

  /* إيصال الإغلاق */
  issueReceipt: (orderId) => request(`/orders/${orderId}/receipt`, { method: "POST" }),
  orderReceipts: (orderId) => request(`/orders/${orderId}/receipts`),

  /* الدردشة */

orderMessages: (orderId, orderSupplierId) => request(`/engagement/orders/${orderId}/messages`, { params: { orderSupplierId } }),
  sendOrderMessage: (orderId, body) => request(`/engagement/orders/${orderId}/messages`, { method: "POST", body }),

  /* شكاوي المندوب (تكت على الطلبية) */
  driverComplaints: (orderId) => request(`/engagement/orders/${orderId}/driver-complaints`),
  closeDriverComplaint: (id, body) => request(`/engagement/driver-complaints/${id}/close`, { method: "PATCH", body }),

  /* الدعم الفني (حسابي → المساعدة) — عميل/مورد/مندوب */
  supportMessages: () => request("/support/mine"),
  sendSupportMessage: (body) => request("/support/mine", { method: "POST", body: { body } }),

  /* صندوق الدعم الفني — لوحة الإدارة، مفصول حسب النوع: customer / supplier / driver */
  adminSupportThreads: (type) => request("/support/threads", { params: { type, limit: 500 } }),
  adminSupportThread: (type, actorId) => request(`/support/threads/${type}/${actorId}`),
  adminSendSupportMessage: (type, actorId, body) =>
    request(`/support/threads/${type}/${actorId}`, { method: "POST", body: { body } }),
  adminSupportUnreadCounts: () => request("/support/unread-counts"),

  /* التقييم والشكاوى */
  submitFeedback: (body) => request("/engagement/feedback", { method: "POST", body }),
  feedbackList: (params) => request("/engagement/feedback", { params }),
  resolveFeedback: (id, body) => request(`/engagement/feedback/${id}/resolve`, { method: "PATCH", body }),

  /* المفضلة */
  favorites: () => request("/engagement/favorites"),
  addFavorite: (productId) => request(`/engagement/favorites/${productId}`, { method: "POST" }),
  removeFavorite: (productId) => request(`/engagement/favorites/${productId}`, { method: "DELETE" }),

  /* الإشعارات */
  notifications: () => request("/engagement/notifications"),
  markNotificationRead: (id) => request(`/engagement/notifications/${id}/read`, { method: "PATCH" }),
  markAllNotificationsRead: () => request("/engagement/notifications/read-all", { method: "POST" }),

  /* المرتجعات */
  createReturn: (body) => request("/engagement/returns", { method: "POST", body }),
  returns: (params) => request("/engagement/returns", { params }),
  setReturnStatus: (id, body) => request(`/engagement/returns/${id}/status`, { method: "PATCH", body }),

  /* الأصول التشغيلية */
  assets: (type) => request("/assets", { params: { type } }),
  createAsset: (body) => request("/assets", { method: "POST", body }),
  assetsSummary: () => request("/assets/summary"),
  addAssetRun: (id, body) => request(`/assets/${id}/runs`, { method: "POST", body }),
  assetRuns: (id, params) => request(`/assets/${id}/runs`, { params }),
  addAssetTrip: (id, body) => request(`/assets/${id}/trips`, { method: "POST", body }),
  assetTrips: (id, params) => request(`/assets/${id}/trips`, { params }),
  addAssetMaintenance: (id, body) => request(`/assets/${id}/maintenance`, { method: "POST", body }),

  /* أداء الموظفين */
  setAttendance: (id, body) => request(`/employees/${id}/attendance`, { method: "POST", body }),
  attendance: (id, params) => request(`/employees/${id}/attendance`, { params }),
  addReview: (id, body) => request(`/employees/${id}/reviews`, { method: "POST", body }),
  reviews: (id) => request(`/employees/${id}/reviews`),

  /* سلة العميل المحفوظة (للإدارة) + كشف بحث العملاء */
  customerCart: (id, signal) => request(`/carts/customer/${id}`, { signal }),
  clearCustomerCart: (id) => request(`/carts/customer/${id}`, { method: "DELETE" }),
  // from/to (لو موجودين) يتغلّبون على days في الخادم
  searchLogAdmin: ({ days, from, to, onlyEmpty, q } = {}, signal) =>
    request("/search-log/admin", {
      signal,
      params: {
        days: from || to ? undefined : (days || 30), from, to,
        onlyEmpty: onlyEmpty ? 1 : 0, q: (q || "").trim() || undefined,
      },
    }),

  /* البانرات الترويجية */
  banners: () => request("/banners"),
  adminBanners: () => request("/banners/admin"),
  createBanner: (body) => request("/banners", { method: "POST", body }),
  updateBanner: (id, body) => request(`/banners/${id}`, { method: "PATCH", body }),
  deleteBanner: (id) => request(`/banners/${id}`, { method: "DELETE" }),

  /* رفع الصور — الباك إند يرجّع مسارًا نسبيًا (/uploads/xxx.jpg)، نحوّله هنا لرابط
     كامل لأن الفورمات (مثل إضافة صنف) تتحقق إنه رابط كامل قبل إرساله */
  uploadImage: async (file) => {
    const form = new FormData();
    form.append("image", file);
    const headers = {};
    if (session.token) headers.Authorization = `Bearer ${session.token}`;
    const res = await fetch(`${BASE_URL}/uploads/image`, { method: "POST", headers, body: form });
    const payload = await res.json().catch(() => ({}));
    guardAuthFailure(res.status, payload, "/uploads");
    if (!res.ok) throw new ApiError(res.status, payload.error || "تعذّر رفع الصورة");
    const origin = new URL(BASE_URL, window.location.origin).origin;
    return { ...payload, url: new URL(payload.url, origin).href };
  },

  // رفع صور أصناف دفعة وحدة — اسم كل ملف (بدون الامتداد) لازم يكون نفس رقم
  // الصنف عند المورد (supplier_sku) بالضبط عشان تتحدد وجهتها الصح
  uploadProductImagesBulk: async (files, supplierId) => {
    const form = new FormData();
    for (const f of files) form.append("images", f);
    if (supplierId) form.append("supplierId", supplierId);
    const headers = {};
    if (session.token) headers.Authorization = `Bearer ${session.token}`;
    const res = await fetch(`${BASE_URL}/uploads/product-images/bulk`, { method: "POST", headers, body: form });
    const payload = await res.json().catch(() => ({}));
    guardAuthFailure(res.status, payload, "/uploads");
    if (!res.ok) throw new ApiError(res.status, payload.error || "تعذّر رفع الصور");
    return payload;
  },
};
