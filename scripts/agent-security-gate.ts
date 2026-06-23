import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

type Severity = "critical" | "high" | "medium" | "low" | "info";
type GateStatus = "PASS" | "FAIL";

type SecurityGateFinding = {
  id: string;
  ruleId: string;
  severity: Severity;
  file: string;
  line: number;
  title: string;
  evidence: string;
  recommendation: string;
  allowlisted?: boolean;
  allowlistReason?: string;
  owner?: string;
};

type SecurityGateAllowlistItem = {
  id: string;
  arquivo?: string;
  file?: string;
  motivo: string;
  controleCompensatorio?: string;
  compensatingControl?: string;
  data: string;
  owner: string;
};

type SecurityGateReport = {
  generatedAt: string;
  status: GateStatus;
  filesScanned: number;
  findings: SecurityGateFinding[];
  activeFindings: SecurityGateFinding[];
  allowlistedFindings: SecurityGateFinding[];
  counts: Record<Severity, number>;
  allowlistedCount: number;
  reportPath: string;
};

type RouteRecord = {
  method: string;
  endpoint: string;
  file: string;
  line: number;
  block: string;
  authenticatedByMiddleware: boolean;
};

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, "..");
const defaultAllowlistPath = path.join(repoRoot, "scripts", "security-gate-allowlist.json");
const defaultReportPath = path.join(repoRoot, "tmp", "agent-security-gate-report.json");

const SENSITIVE_ID_NAMES = [
  "accountId",
  "propertyId",
  "tenantId",
  "organizationId",
  "userId",
  "reservationId",
  "guestId",
  "roomId",
  "roomTypeId",
  "paymentId",
  "channelId",
  "integrationId",
];

const PUBLIC_ENDPOINT_PREFIXES = [
  "/api/health",
  "/api/auth/login",
  "/api/webhooks/",
  "/api/payments/webhooks/",
  "/api/payment-gateways/mercadopago/oauth/callback",
];

const PROPERTY_SCOPE_CONTROLS = [
  "requireDbPropertyAccess",
  "assertUserPropertyAccess",
  "getScopedPropertyContext",
  "getChannelPropertyContext",
  "getProvisionedChannelPropertyContext",
  "getProperty(req.security",
  "getProperty(req.security!",
  "getInventoryStore().getProperty",
  "getApprovalRequestStore().create",
  "runRoomixAgentChat",
];

const PERMISSION_CONTROLS = [
  "requireDbPermission",
  "requireAnyDbPermission",
  "requireSuperadmin",
  "requirePlatformSuperadmin",
  "hasPermission",
  "securityRole",
  "SUPER_ADMIN_ROOMIX",
  "authorizeCronRequest",
];

const REPOSITORY_SCOPE_CONTROLS = [
  "tenant_id",
  "property_id",
  "organization_id",
  "AuthContext",
  "assertPropertyAccess",
  "assertSuperadmin",
  "SUPER_ADMIN_ROOMIX",
  "getPropertyRow(context",
  "canAccessAllProperties",
];

const SENSITIVE_FRONTEND_ENV = /(OPENAI|ANTHROPIC|GEMINI|SECRET|TOKEN|PASSWORD|PRIVATE|API[_-]?KEY|AUTH)/i;
const SENSITIVE_RESPONSE_KEYS = /(passwordHash|accessToken|refreshToken|apiKeyEncrypted|secret|authorization|cookie)/i;

const toPosix = (value: string) => value.replace(/\\/g, "/");
const readText = (file: string) => fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
const unique = <T>(items: T[]) => Array.from(new Set(items.filter(Boolean)));
const countChar = (text: string, char: string) => Array.from(text).filter((item) => item === char).length;

const slug = (value: string) =>
  value.replace(/[^a-z0-9]+/gi, "_").replace(/^_+|_+$/g, "").toLowerCase().slice(0, 90);

const severityRank: Record<Severity, number> = {
  info: 0,
  low: 1,
  medium: 2,
  high: 3,
  critical: 4,
};

const parseArgs = (argv: string[]) => {
  const args = {
    root: repoRoot,
    allowlistPath: defaultAllowlistPath,
    reportPath: defaultReportPath,
    json: true,
    selfTest: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const item = argv[index];
    if (item === "--root") args.root = path.resolve(argv[++index] || args.root);
    if (item === "--allowlist") args.allowlistPath = path.resolve(argv[++index] || args.allowlistPath);
    if (item === "--report") args.reportPath = path.resolve(argv[++index] || args.reportPath);
    if (item === "--no-json") args.json = false;
    if (item === "--self-test") args.selfTest = true;
  }
  return args;
};

const listFiles = (root: string) => {
  const output: string[] = [];
  const visit = (dir: string) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (["node_modules", "dist", ".git", "tmp", "data", ".cache"].includes(entry.name)) continue;
      const absolute = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        visit(absolute);
      } else if (/\.tsx?$/.test(entry.name)) {
        const relative = toPosix(path.relative(root, absolute));
        if (
          relative === "server.ts" ||
          relative.startsWith("server/") ||
          relative.startsWith("src/services/") ||
          relative.startsWith("src/components/") ||
          relative === "src/App.tsx"
        ) {
          output.push(absolute);
        }
      }
    }
  };
  visit(root);
  return output;
};

const isPublicEndpoint = (endpoint: string) =>
  PUBLIC_ENDPOINT_PREFIXES.some((entry) => endpoint === entry || endpoint.startsWith(entry));

const blockHasAny = (block: string, patterns: string[]) => patterns.some((pattern) => block.includes(pattern));

const blockHasSensitiveId = (block: string) =>
  SENSITIVE_ID_NAMES.some((id) => new RegExp(`\\b${id}\\b|:${id}\\b`).test(block));

const findLine = (source: string, pattern: string | RegExp) => {
  const lines = source.split(/\r?\n/);
  const index = lines.findIndex((line) => typeof pattern === "string" ? line.includes(pattern) : pattern.test(line));
  return index >= 0 ? index + 1 : 1;
};

const extractRoutes = (root: string): RouteRecord[] => {
  const relativePath = "server.ts";
  const source = readText(path.join(root, relativePath));
  const lines = source.split(/\r?\n/);
  const authMiddlewareLine =
    lines.findIndex((line) => line.includes('app.use("/api", authenticatePersistentRequired')) + 1;
  const routes: RouteRecord[] = [];

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (!/app\.(get|post|put|patch|delete)\s*\(/.test(line)) continue;

    const blockLines: string[] = [];
    let depth = 0;
    let started = false;
    for (let cursor = index; cursor < Math.min(lines.length, index + 180); cursor += 1) {
      const current = lines[cursor];
      blockLines.push(current);
      depth += countChar(current, "(") - countChar(current, ")");
      started = true;
      if (started && depth <= 0 && blockLines.length > 1) break;
    }

    const block = blockLines.join("\n");
    const match = block.match(/app\.(get|post|put|patch|delete)\s*\(\s*["'`]([^"'`]+)["'`]/s);
    if (!match) continue;
    const endpoint = match[2];
    const routeLine = index + 1;
    routes.push({
      method: match[1].toUpperCase(),
      endpoint,
      file: relativePath,
      line: routeLine,
      block,
      authenticatedByMiddleware: endpoint.startsWith("/api") && routeLine > authMiddlewareLine,
    });
  }

  return routes;
};

const routeFindingId = (prefix: string, route: RouteRecord) =>
  `${prefix}_${route.method.toLowerCase()}_${slug(route.endpoint)}`;

const analyzeRoutes = (root: string): SecurityGateFinding[] => {
  const findings: SecurityGateFinding[] = [];
  const routes = extractRoutes(root);

  for (const route of routes) {
    if (!route.endpoint.startsWith("/api") || isPublicEndpoint(route.endpoint)) continue;

    const endpointLabel = `${route.method} ${route.endpoint}`;
    const hasLocalAuth = /resolveSessionToken|req\.security|authenticatePersistentRequired|verifyPasswordHash/.test(route.block);
    const hasPropertyScope = blockHasAny(route.block, PROPERTY_SCOPE_CONTROLS);
    const hasPermission = blockHasAny(route.block, PERMISSION_CONTROLS);
    const hasSuperadmin = /requirePlatformSuperadmin|requireSuperadmin|SUPER_ADMIN_ROOMIX/.test(route.block);
    const pathHasPropertyId = route.endpoint.includes(":propertyId") || /req\.params\.propertyId/.test(route.block);
    const isAdminRoute = /\/admin|\/audit|\/agents\/center|diagnostics|pending-agent|brain|superadmin/i.test(route.endpoint);
    const isSensitiveDomainRoute = /payment|reservation|guest|channel|fnrh|checkin|room|room-type|user|permission/i.test(route.endpoint);

    if (!route.authenticatedByMiddleware && !hasLocalAuth) {
      findings.push({
        id: routeFindingId("api_auth_missing", route),
        ruleId: "api-auth-required",
        severity: "critical",
        file: route.file,
        line: route.line,
        title: "Rota /api sem autenticacao confirmada",
        evidence: `${endpointLabel} aparece fora do middleware autenticado e sem auth local evidente.`,
        recommendation: "Mover a rota para depois de authenticatePersistentRequired ou adicionar guard local comprovado.",
      });
    } else if (!route.authenticatedByMiddleware) {
      findings.push({
        id: routeFindingId("api_auth_pre_middleware", route),
        ruleId: "api-auth-pre-middleware-review",
        severity: "high",
        file: route.file,
        line: route.line,
        title: "Rota /api antes do middleware global de autenticacao",
        evidence: `${endpointLabel} usa auth local fora do middleware global.`,
        recommendation: "Manter somente se houver justificativa e controle compensatorio em allowlist.",
      });
    }

    if (pathHasPropertyId && !hasPropertyScope && !hasSuperadmin) {
      findings.push({
        id: routeFindingId("property_scope_missing", route),
        ruleId: "property-access-required",
        severity: "critical",
        file: route.file,
        line: route.line,
        title: "Rota com propertyId sem validacao de acesso",
        evidence: `${endpointLabel} usa propertyId, mas o bloco nao tem guard de propriedade conhecido.`,
        recommendation: "Adicionar requireDbPropertyAccess, assertUserPropertyAccess, getScopedPropertyContext ou controle equivalente.",
      });
    }

    if (isAdminRoute && !hasSuperadmin) {
      findings.push({
        id: routeFindingId("admin_guard_missing", route),
        ruleId: "admin-superadmin-required",
        severity: "critical",
        file: route.file,
        line: route.line,
        title: "Endpoint interno/admin sem guard SUPER_ADMIN_ROOMIX",
        evidence: `${endpointLabel} parece interno/admin e nao tem requireSuperadmin/requirePlatformSuperadmin evidente.`,
        recommendation: "Proteger com requirePlatformSuperadmin ou demonstrar controle equivalente.",
      });
    }

    if (isSensitiveDomainRoute && !hasPermission && !hasPropertyScope && !hasSuperadmin) {
      findings.push({
        id: routeFindingId("sensitive_route_guard_missing", route),
        ruleId: "sensitive-route-guard-required",
        severity: "high",
        file: route.file,
        line: route.line,
        title: "Rota sensivel sem guard de permissao/escopo evidente",
        evidence: `${endpointLabel} pertence a dominio sensivel e nao mostrou permissao, propriedade ou admin guard.`,
        recommendation: "Adicionar permission guard e escopo tenant/property antes de acessar dados.",
      });
    }

    const bodyScopeIds = unique(
      (route.block.match(/req\.body(?:\?\.)?(?:context\?\.)?[A-Za-z]*(?:Id|_id)|body\.[A-Za-z]*(?:Id|_id)/g) || [])
        .map((item) => item.split(".").pop() || item),
    );
    if (bodyScopeIds.length > 0 && !hasPropertyScope && !hasSuperadmin && !route.block.includes("runRoomixAgentChat")) {
      findings.push({
        id: routeFindingId("client_scope_body_review", route),
        ruleId: "client-scope-body-review",
        severity: "medium",
        file: route.file,
        line: route.line,
        title: "Endpoint recebe IDs sensiveis do cliente",
        evidence: `${endpointLabel} le IDs do body: ${bodyScopeIds.join(", ")}.`,
        recommendation: "Derivar escopo do AuthContext ou validar explicitamente antes de consultar dados.",
      });
    }

    if (/res\.json\s*\([^)]*(passwordHash|accessToken|refreshToken|apiKey|secret|authorization|cookie)/is.test(route.block)) {
      findings.push({
        id: routeFindingId("sensitive_response_key", route),
        ruleId: "no-sensitive-response-fields",
        severity: "critical",
        file: route.file,
        line: route.line,
        title: "Resposta de API pode expor segredo",
        evidence: `${endpointLabel} tem res.json com nome de campo sensivel no bloco.`,
        recommendation: "Remover segredo da resposta, retornar apenas flags booleanas/sumarios sanitizados.",
      });
    }
  }

  return findings;
};

const analyzeAgentControls = (root: string): SecurityGateFinding[] => {
  const findings: SecurityGateFinding[] = [];
  const typesPath = path.join(root, "server", "agents", "types.ts");
  const registryPath = path.join(root, "server", "agents", "agentRegistry.ts");
  const toolsPath = path.join(root, "server", "agents", "tools.ts");
  const orchestratorPath = path.join(root, "server", "agents", "orchestrator.ts");
  const providersPath = path.join(root, "server", "agents", "providers.ts");
  const safetyPath = path.join(root, "server", "agents", "safety.ts");
  const types = readText(typesPath);
  const registry = readText(registryPath);
  const tools = readText(toolsPath);
  const orchestrator = readText(orchestratorPath);
  const providers = readText(providersPath);
  const safety = readText(safetyPath);
  const toolUnion = types.match(/export type RoomixAgentToolName\s*=([\s\S]*?);/);
  const toolNames = unique(Array.from((toolUnion?.[1] || "").matchAll(/"([^"]+)"/g)).map((match) => match[1]));
  const matrix = registry.slice(Math.max(0, registry.indexOf("ROOMIX_AGENT_PERMISSION_MATRIX")));

  if (!orchestrator.includes("readOnly: true") || /readOnly\s*:\s*(body|req|clientContext|Boolean\()/i.test(orchestrator)) {
    findings.push({
      id: "agent_chat_readonly_not_forced",
      ruleId: "agent-readonly-forced",
      severity: "critical",
      file: "server/agents/orchestrator.ts",
      line: findLine(orchestrator, /readOnly/),
      title: "Agent chat pode aceitar readOnly do frontend",
      evidence: "O orquestrador nao demonstrou readOnly true fixo ou parece derivar readOnly do cliente.",
      recommendation: "Forcar readOnly: true no backend para todos os agentes nesta fase.",
    });
  }

  if (!orchestrator.includes("validateSafeIntent")) {
    findings.push({
      id: "agent_chat_prompt_safety_missing",
      ruleId: "agent-prompt-safety-required",
      severity: "high",
      file: "server/agents/orchestrator.ts",
      line: 1,
      title: "Agent chat sem validacao central de intencao proibida",
      evidence: "validateSafeIntent nao foi encontrado no orquestrador.",
      recommendation: "Bloquear pedidos de secrets, cross-tenant e acoes de escrita antes de selecionar tools.",
    });
  }

  if (!providers.includes("buildSafeLlmInput") || !safety.includes("redactAgentSensitiveData")) {
    findings.push({
      id: "llm_context_sanitizer_missing",
      ruleId: "llm-context-sanitizer-required",
      severity: "critical",
      file: "server/agents/providers.ts",
      line: 1,
      title: "Provider LLM sem sanitizacao central",
      evidence: "buildSafeLlmInput/redactAgentSensitiveData nao foi confirmado antes do provider.",
      recommendation: "Sanitizar e limitar contexto antes de qualquer chamada LLM.",
    });
  }

  for (const toolName of toolNames) {
    if (!matrix.includes(`"${toolName}"`)) {
      findings.push({
        id: `agent_tool_missing_permission_matrix_${slug(toolName)}`,
        ruleId: "agent-tool-permission-matrix",
        severity: "critical",
        file: "server/agents/agentRegistry.ts",
        line: findLine(registry, "ROOMIX_AGENT_PERMISSION_MATRIX"),
        title: "Tool de agente sem matriz de permissao",
        evidence: `${toolName} existe em RoomixAgentToolName, mas nao aparece na ROOMIX_AGENT_PERMISSION_MATRIX.`,
        recommendation: "Registrar a tool em propertyTools, internalOnlyTools ou forbiddenTools para cada agente.",
      });
    }
    if (!new RegExp(`case\\s+["']${toolName}["']`).test(tools)) {
      findings.push({
        id: `agent_tool_missing_execute_case_${slug(toolName)}`,
        ruleId: "agent-tool-execute-case",
        severity: "high",
        file: "server/agents/tools.ts",
        line: findLine(tools, "executeAgentTool"),
        title: "Tool de agente sem case no executor",
        evidence: `${toolName} existe no contrato, mas nao aparece em executeAgentTool.`,
        recommendation: "Adicionar case seguro ou remover a tool do contrato.",
      });
    }
  }

  const exportedToolMatches = Array.from(tools.matchAll(/export const (\w+)\s*=\s*async\s*\(([\s\S]*?)\):\s*Promise<AgentToolResult>\s*=>\s*([\s\S]*?)(?=\nexport const|\nconst executeAgentTool|\nexport const executeAgentTool|$)/g));
  for (const match of exportedToolMatches) {
    const functionName = match[1];
    const params = match[2];
    const block = match[3];
    if (!params.includes("propertyId") && !block.includes("propertyId")) continue;
    if (
      block.includes("loadPropertyCore") ||
      block.includes("context.authContext") ||
      block.includes("SUPER_ADMIN_ROOMIX") ||
      block.includes("assertUserPropertyAccess") ||
      block.includes("inventoryStore.getProperty")
    ) {
      continue;
    }
    findings.push({
      id: `agent_tool_property_scope_inconclusive_${slug(functionName)}`,
      ruleId: "agent-tool-property-scope-required",
      severity: "high",
      file: "server/agents/tools.ts",
      line: findLine(tools, `export const ${functionName}`),
      title: "Tool de agente usa propertyId sem escopo evidente",
      evidence: `${functionName} aceita/usa propertyId sem AuthContext/store scoped evidente no bloco.`,
      recommendation: "Validar property access antes da consulta ou usar stores que exigem AuthContext.",
    });
  }

  return findings;
};

const analyzeRepositories = (root: string, files: string[]): SecurityGateFinding[] => {
  const findings: SecurityGateFinding[] = [];
  const repositoryFiles = files.filter((file) =>
    /server[\\/]((db|fnrh)[\\/].*(Repository|repository)\.ts|db[\\/].*Repository\.ts)/.test(file),
  );

  for (const absolute of repositoryFiles) {
    const source = readText(absolute);
    const relative = toPosix(path.relative(root, absolute));
    const lines = source.split(/\r?\n/);
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index];
      if (!/SELECT\s+\*|UPDATE\s+|DELETE\s+FROM/i.test(line)) continue;
      if (!/WHERE\s+(?:\w+\.)?id\s*=\s*(?:\?|[$]\d+)/i.test(line)) continue;
      const window = lines.slice(Math.max(0, index - 12), Math.min(lines.length, index + 13)).join("\n");
      const hasScope = blockHasAny(window, REPOSITORY_SCOPE_CONTROLS);
      const isLikelyExternalIdempotencyLookup = /idempotency|external_|webhook|event_id|session/i.test(window);
      if (!hasScope && !isLikelyExternalIdempotencyLookup) {
        findings.push({
          id: `repository_direct_id_without_scope_${slug(relative)}_${index + 1}`,
          ruleId: "repository-direct-id-scope",
          severity: "high",
          file: relative,
          line: index + 1,
          title: "Repository consulta por id sem escopo tenant/property evidente",
          evidence: line.trim().slice(0, 220),
          recommendation: "Adicionar tenant_id/property_id/account scope na query ou provar controle equivalente no metodo.",
        });
      }
    }
  }

  return findings;
};

const analyzeFrontendSecrets = (root: string, files: string[]): SecurityGateFinding[] => {
  const findings: SecurityGateFinding[] = [];
  const frontendFiles = files.filter((file) => toPosix(path.relative(root, file)).startsWith("src/"));

  for (const absolute of frontendFiles) {
    const source = readText(absolute);
    const relative = toPosix(path.relative(root, absolute));
    const lines = source.split(/\r?\n/);
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index];
      const envMatch = line.match(/process\.env(?:\?\.|\.)\[?["'`]?([A-Z0-9_]+)?/);
      if (envMatch && SENSITIVE_FRONTEND_ENV.test(envMatch[1] || line)) {
        findings.push({
          id: `frontend_sensitive_env_${slug(relative)}_${index + 1}`,
          ruleId: "no-sensitive-env-in-frontend",
          severity: "critical",
          file: relative,
          line: index + 1,
          title: "Frontend referencia env sensivel",
          evidence: line.trim().slice(0, 220),
          recommendation: "Mover segredo para backend e expor apenas estado publico/sanitizado.",
        });
      }
      if (/OPENAI_API_KEY|ANTHROPIC_API_KEY|GEMINI_API_KEY|ROOMIX_AUTH_SECRET/.test(line)) {
        findings.push({
          id: `frontend_secret_literal_${slug(relative)}_${index + 1}`,
          ruleId: "no-secret-literals-in-frontend",
          severity: "critical",
          file: relative,
          line: index + 1,
          title: "Frontend contem literal de segredo",
          evidence: line.trim().slice(0, 220),
          recommendation: "Remover referencia de segredo do bundle frontend.",
        });
      }
    }
  }

  return findings;
};

const analyzeSensitiveResponses = (root: string, files: string[]): SecurityGateFinding[] => {
  const findings: SecurityGateFinding[] = [];
  for (const absolute of files.filter((file) => toPosix(path.relative(root, file)).startsWith("server/") || path.basename(file) === "server.ts")) {
    const source = readText(absolute);
    const relative = toPosix(path.relative(root, absolute));
    const lines = source.split(/\r?\n/);
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index];
      if (!/res\.json/.test(line)) continue;
      const window = lines.slice(index, Math.min(lines.length, index + 4)).join("\n");
      if (SENSITIVE_RESPONSE_KEYS.test(window) && !/hasAccessToken|hasRefreshToken|hasApiKey|safeAuthUser|sanitize|redact|toPublic|Encrypted/.test(window)) {
        findings.push({
          id: `server_sensitive_response_${slug(relative)}_${index + 1}`,
          ruleId: "no-sensitive-response-fields",
          severity: "high",
          file: relative,
          line: index + 1,
          title: "Resposta backend pode conter campo sensivel",
          evidence: line.trim().slice(0, 220),
          recommendation: "Retornar flags/sumarios sanitizados em vez de segredos, tokens ou hashes.",
        });
      }
    }
  }
  return findings;
};

const analyzeStackTraceExposure = (root: string, files: string[]): SecurityGateFinding[] => {
  const findings: SecurityGateFinding[] = [];
  for (const absolute of files.filter((file) => toPosix(path.relative(root, file)).startsWith("server/") || path.basename(file) === "server.ts")) {
    const source = readText(absolute);
    const relative = toPosix(path.relative(root, absolute));
    const lines = source.split(/\r?\n/);
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index];
      if (/res\.(json|send)\s*\([^)]*(stack|error\.message|String\(error\))/i.test(line)) {
        findings.push({
          id: `server_stacktrace_response_${slug(relative)}_${index + 1}`,
          ruleId: "no-stacktrace-to-frontend",
          severity: "high",
          file: relative,
          line: index + 1,
          title: "Erro backend pode expor stack/message cru",
          evidence: line.trim().slice(0, 220),
          recommendation: "Usar sendError/handleSecurityError com codigo seguro.",
        });
      }
    }
  }
  return findings;
};

const loadAllowlist = (allowlistPath: string): SecurityGateAllowlistItem[] => {
  if (!fs.existsSync(allowlistPath)) return [];
  const parsed = JSON.parse(fs.readFileSync(allowlistPath, "utf8"));
  if (!Array.isArray(parsed)) throw new Error(`Security gate allowlist must be an array: ${allowlistPath}`);
  for (const item of parsed) {
    for (const key of ["id", "motivo", "data", "owner"]) {
      if (!item[key]) throw new Error(`Security gate allowlist item missing ${key}: ${JSON.stringify(item)}`);
    }
    if (!item.arquivo && !item.file) throw new Error(`Security gate allowlist item missing arquivo/file: ${item.id}`);
    if (!item.controleCompensatorio && !item.compensatingControl) {
      throw new Error(`Security gate allowlist item missing controleCompensatorio: ${item.id}`);
    }
    if (String(item.arquivo || item.file).includes("*")) {
      throw new Error(`Security gate allowlist cannot use wildcard file entries: ${item.id}`);
    }
  }
  return parsed as SecurityGateAllowlistItem[];
};

const applyAllowlist = (findings: SecurityGateFinding[], allowlist: SecurityGateAllowlistItem[]) => {
  const byId = new Map(allowlist.map((item) => [item.id, item]));
  return findings.map((finding) => {
    const item = byId.get(finding.id);
    if (!item) return finding;
    const allowFile = toPosix(String(item.arquivo || item.file));
    if (allowFile !== finding.file) return finding;
    return {
      ...finding,
      allowlisted: true,
      allowlistReason: `${item.motivo} Controle: ${item.controleCompensatorio || item.compensatingControl}`,
      owner: item.owner,
    };
  });
};

export const runSecurityGate = ({
  root,
  allowlistPath,
  reportPath,
  writeJson = true,
}: {
  root: string;
  allowlistPath: string;
  reportPath: string;
  writeJson?: boolean;
}): SecurityGateReport => {
  const files = listFiles(root);
  const allowlist = loadAllowlist(allowlistPath);
  const rawFindings = [
    ...analyzeRoutes(root),
    ...analyzeAgentControls(root),
    ...analyzeRepositories(root, files),
    ...analyzeFrontendSecrets(root, files),
    ...analyzeSensitiveResponses(root, files),
    ...analyzeStackTraceExposure(root, files),
  ].sort((a, b) => severityRank[b.severity] - severityRank[a.severity] || a.id.localeCompare(b.id));
  const findings = applyAllowlist(rawFindings, allowlist);
  const activeFindings = findings.filter((finding) => !finding.allowlisted);
  const allowlistedFindings = findings.filter((finding) => finding.allowlisted);
  const counts = {
    critical: activeFindings.filter((finding) => finding.severity === "critical").length,
    high: activeFindings.filter((finding) => finding.severity === "high").length,
    medium: activeFindings.filter((finding) => finding.severity === "medium").length,
    low: activeFindings.filter((finding) => finding.severity === "low").length,
    info: activeFindings.filter((finding) => finding.severity === "info").length,
  };
  const status: GateStatus = counts.critical + counts.high > 0 ? "FAIL" : "PASS";
  const report: SecurityGateReport = {
    generatedAt: new Date().toISOString(),
    status,
    filesScanned: files.length,
    findings,
    activeFindings,
    allowlistedFindings,
    counts,
    allowlistedCount: allowlistedFindings.length,
    reportPath: toPosix(path.relative(root, reportPath)),
  };

  if (writeJson) {
    fs.mkdirSync(path.dirname(reportPath), { recursive: true });
    fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  }

  return report;
};

const printReport = (report: SecurityGateReport) => {
  console.log("Roomix Agent Security Gate");
  console.log(`Status: ${report.status}`);
  console.log(`Files scanned: ${report.filesScanned}`);
  console.log(
    `Findings: critical=${report.counts.critical} high=${report.counts.high} medium=${report.counts.medium} low=${report.counts.low} info=${report.counts.info}`,
  );
  console.log(`Allowlisted: ${report.allowlistedCount}`);
  console.log(`Report: ${report.reportPath}`);

  const showFindings = (label: string, findings: SecurityGateFinding[]) => {
    if (findings.length === 0) return;
    console.log(`\n${label}`);
    for (const finding of findings.slice(0, 30)) {
      console.log(`- [${finding.severity}] ${finding.id} ${finding.file}:${finding.line}`);
      console.log(`  ${finding.title}`);
      console.log(`  Evidence: ${finding.evidence}`);
      console.log(`  Recommendation: ${finding.recommendation}`);
      if (finding.allowlisted) console.log(`  Allowlist: ${finding.allowlistReason}`);
    }
    if (findings.length > 30) console.log(`  ... ${findings.length - 30} more`);
  };

  showFindings("Active findings", report.activeFindings);
  showFindings("Allowlisted findings", report.allowlistedFindings);
  console.log(`\nFinal status: ${report.status}`);
};

const writeFixture = (root: string, relative: string, content: string) => {
  const absolute = path.join(root, relative);
  fs.mkdirSync(path.dirname(absolute), { recursive: true });
  fs.writeFileSync(absolute, content);
};

const runSelfTest = () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "roomix-security-gate-fixture-"));
  const allowlistPath = path.join(tempRoot, "allowlist.json");
  const reportPath = path.join(tempRoot, "tmp", "report.json");
  writeFixture(tempRoot, "server.ts", `
const app = {} as any;
app.use("/api", authenticatePersistentRequired, sensitiveRateLimiter);
app.get("/api/properties/:propertyId/leak", asyncRoute(async (req, res) => {
  res.json({ propertyId: req.params.propertyId });
}));
app.get("/api/admin/raw", asyncRoute(async (_req, res) => {
  res.json({ ok: true });
}));
app.get("/api/unsafe-error", asyncRoute(async (_req, res) => {
  try {} catch (error) { res.json({ error: error.message, stack: error.stack }); }
}));
`);
  writeFixture(tempRoot, "server/agents/types.ts", `
export type RoomixAgentToolName =
  | "getPropertyOverview"
  | "dangerousTool";
`);
  writeFixture(tempRoot, "server/agents/agentRegistry.ts", `
export const ROOMIX_AGENT_PERMISSION_MATRIX = {
  roomix_property_ops_analyst: { propertyTools: ["getPropertyOverview"], internalOnlyTools: [], forbiddenTools: [] },
};
`);
  writeFixture(tempRoot, "server/agents/tools.ts", `
export const getPropertyOverview = async (context, propertyId): Promise<AgentToolResult> =>
  runTool(context, "getPropertyOverview", { propertyId }, async () => ({ toolName: "getPropertyOverview" }));
export const executeAgentTool = (context, toolName) => {
  switch (toolName) {
    case "getPropertyOverview": return getPropertyOverview(context, "p1");
    default: throw new Error("unknown");
  }
};
`);
  writeFixture(tempRoot, "server/agents/orchestrator.ts", `
export const runRoomixAgentChat = ({ body }) => ({ readOnly: Boolean(body.readOnly) });
`);
  writeFixture(tempRoot, "server/agents/providers.ts", `
export const createProvider = () => ({ input: "raw" });
`);
  writeFixture(tempRoot, "server/agents/safety.ts", `
export const unsafe = true;
`);
  writeFixture(tempRoot, "server/db/unsafeRepository.ts", `
export const getReservation = (db, id) => db.prepare("SELECT * FROM reservations WHERE id = ?").get(id);
`);
  writeFixture(tempRoot, "src/services/leaky.ts", `
export const key = process.env.OPENAI_API_KEY;
`);
  fs.writeFileSync(allowlistPath, JSON.stringify([
    {
      id: "property_scope_missing_get_api_properties_propertyid_leak",
      arquivo: "server.ts",
      motivo: "Fixture validates allowlist behavior.",
      controleCompensatorio: "Synthetic fixture only.",
      data: "2026-05-14",
      owner: "Roomix Security",
    },
  ], null, 2));

  try {
    const report = runSecurityGate({ root: tempRoot, allowlistPath, reportPath, writeJson: true });
    assert.equal(report.status, "FAIL");
    assert(report.allowlistedFindings.some((finding) => finding.id === "property_scope_missing_get_api_properties_propertyid_leak"));
    assert(report.activeFindings.some((finding) => finding.ruleId === "admin-superadmin-required"));
    assert(report.activeFindings.some((finding) => finding.ruleId === "no-sensitive-env-in-frontend"));
    assert(report.activeFindings.some((finding) => finding.ruleId === "agent-tool-permission-matrix"));
    assert(report.activeFindings.some((finding) => finding.ruleId === "agent-readonly-forced"));
    assert(report.activeFindings.some((finding) => finding.ruleId === "repository-direct-id-scope"));
    assert(fs.existsSync(reportPath), "self-test report JSON must be written");
    console.log("[agent:security:gate:self-test] Security gate fixture checks passed.");
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
};

const main = () => {
  const args = parseArgs(process.argv.slice(2));
  if (args.selfTest) {
    runSelfTest();
    return;
  }
  const report = runSecurityGate({
    root: args.root,
    allowlistPath: args.allowlistPath,
    reportPath: args.reportPath,
    writeJson: args.json,
  });
  printReport(report);
  if (report.status === "FAIL") process.exitCode = 1;
};

main();
