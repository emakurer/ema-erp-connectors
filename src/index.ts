import { join } from "node:path";
import { createJsonOrderStore, createJsonTenantStore } from "./core/index.js";
import { createErpApp } from "./server.js";

const port = Number(process.env.PORT || 3096);
const dataDir = process.env.DATA_DIR || "./data";
const adminToken = process.env.ERP_ADMIN_TOKEN || "";
const emaBaseUrl = process.env.EMA_BASE_URL || "https://api.emakurer.dk";
const encryptionKey = process.env.TENANT_ENCRYPTION_KEY || "";

const tenantStore = createJsonTenantStore(join(dataDir, "tenants.json"), encryptionKey);
const orderStore = createJsonOrderStore(join(dataDir, "orders.json"));

const app = createErpApp({ tenantStore, orderStore, adminToken, emaBaseUrl });

app.listen(port, "0.0.0.0", () => {
  console.log(`[EMA ERP Connectors] listening on :${port} (EMA API: ${emaBaseUrl})`);
});
