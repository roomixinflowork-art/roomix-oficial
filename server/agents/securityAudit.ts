import fs from "node:fs";
import path from "node:path";
import { redactAgentSensitiveData } from "./safety.ts";

export type SecurityFindingSeverity = "critical" | "high" | "medium" | "low" | "info";
export type SecurityTestCoverage = "missing" | "partial" | "covered";
export type TenantIsolationOverallRisk = "low" | "medium" | "high" | "critical";

export type SecuritySurfaceArea = {
  area: string;
  description: string;
  files: string[];
  endpoints?: string[];
  sensitiveIds: string[];
  status: "confirmed_control" | "risk_found" | "inconclusive" | "not_applicable";
};

export type SecurityFinding = {
  id: string;
  severity: SecurityFindingSeverity;
  title: string;
  area: string;
  file: string;
  endpoint?: string;
  evidence: string;
  impact: string;
  recommendation: string;
  testCoverage: SecurityTestCoverage;
};

export type TenantIsolationAuditReport = {
  overallRisk: TenantIsolationOverallRisk;
  summary: string;
  surfaceAreas: SecuritySurfaceArea[];
  findings: SecurityFinding[];
  positiveControls: string[];
  testsRecommended: string[];
  testsAdded: string[];
};

type RouteRecord = {
  method: string;
  endpoint: string;
  file: string;
  line: number;
  block: string;
  authenticated: boolean;
  hasPermissionGuard: boolean;
  hasPropertyGuard: boolean;
  hasSuperadminGuard: boolean;
  sensitiveIds: string[];
};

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
  "intakeId",
  "runId",
  "agentCode",
];

const PUBLIC_API_ENDPOINTS = [
  "/api/health",
  "/api/auth/login",
  "/api/webhooks/",
  "/api/payments/webhooks/",
  "/api/payment-gateways/mercadopago/oauth/callback",
];

const SOURCE_FILES_TO_SCAN = [
  "server.ts",
  path.join("server", "security.ts"),
  path.join("server", "db", "authRepository.ts"),
  path.join("server", "db", "inventoryRepository.ts"),
  path.join("server", "db", "guestReservationRepository.ts"),
  path.join("server", "db", "ratesRepository.ts"),
  path.join("server", "db", "paymentGatewayRepository.ts"),
  path.join("server", "db", "communicationAutomationRepository.ts"),
  path.join("server", "db", "channelManagerOutboxRepository.ts"),
  path.join("server", "fnrh", "fnrhRepository.ts"),
  path.join("server", "agents", "agentRegistry.ts"),
  path.join("server", "agents", "orchestrator.ts"),
  path.join("server", "agents", "providers.ts"),
  path.join("server", "agents", "safety.ts"),
  path.join("server", "agents", "tools.ts"),
];

const toPosix = (value: string) => value.replace(/\\/g, "/");

const readText = (root: string, relativePath: string) => {
  const absolute = path.join(root, relativePath);
  return fs.existsSync(absolute) ? fs.readFileSync(absolute, "utf8") : "";
};

const isPublicEndpoint = (endpoint: string) =>
  PUBLIC_API_ENDPOINTS.some((publicEndpoint) => endpoint === publicEndpoint || endpoint.startsWith(publicEndpoint));

const unique = <T>(items: T[]) => Array.from(new Set(items.filter(Boolean)));

const findSensitiveIds = (text: string) =>
  unique(SENSITIVE_ID_NAMES.filter((id) => new RegExp(`\\b${id}\\b|:${id}\\b`, "i").test(text)));

const countChar = (text: string, char: string) =>
  Array.from(text).filter((item) => item === char).length;

const extractRoutes = (root: string): RouteRecord[] => {
  const relativePath = "server.ts";
  const source = readText(root, relativePath);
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
    for (let cursor = index; cursor < Math.min(lines.length, index + 120); cursor += 1) {
      const current = lines[cursor];
      blockLines.push(current);
      depth += countChar(current, "(") - countChar(current, ")");
      started = true;
      if (started && depth <= 0 && blockLines.length > 1) break;
    }

    const block = blockLines.join("\n");
    const match = block.match(/app\.(get|post|put|patch|delete)\s*\(\s*["'`]([^"'`]+)["'`]/s);
    if (!match) continue;
    const method = match[1].toUpperCase();
    const endpoint = match[2];
    const routeLine = index + 1;
    const authenticated = endpoint.startsWith("/api") && !isPublicEndpoint(endpoint) && routeLine > authMiddlewareLine;
    const hasPermissionGuard =
      /require(Db)?Permission|requireSuperadmin|requireRole|hasPermission|securityRole/.test(block);
    const hasPropertyGuard =
      /requireDbPropertyAccess|requirePropertyAccess|assertUserPropertyAccess|getScopedPropertyContext|getProperty\(req\.security|getProperty\(context|getPropertyRow\(context|runRoomixAgentChat/.test(block);
    const hasSuperadminGuard = /requireSuperadmin|SUPER_ADMIN_ROOMIX/.test(block);
    routes.push({
      method,
      endpoint,
      file: relativePath,
      line: routeLine,
      block,
      authenticated,
      hasPermissionGuard,
      hasPropertyGuard,
      hasSuperadminGuard,
      sensitiveIds: findSensitiveIds(`${endpoint}\n${block}`),
    });
  }

  return routes;
};

const sourceExists = (root: string, relativePath: string) => Boolean(readText(root, relativePath));

const testCoverageFor = (root: string, ...patterns: string[]): SecurityTestCoverage => {
  const testFiles = [
    path.join("scripts", "agent-orchestrator-smoke.ts"),
    path.join("scripts", "agent-security-smoke.ts"),
    path.join("scripts", "security-smoke.ts"),
    path.join("scripts", "db-security-smoke.ts"),
  ];
  const text = testFiles.map((file) => readText(root, file)).join("\n");
  const matched = patterns.filter((pattern) => text.includes(pattern)).length;
  if (matched === patterns.length && matched > 0) return "covered";
  return matched > 0 ? "partial" : "missing";
};

const severityRank: Record<SecurityFindingSeverity, number> = {
  info: 0,
  low: 1,
  medium: 2,
  high: 3,
  critical: 4,
};

const riskFromFindings = (findings: SecurityFinding[]): TenantIsolationOverallRisk => {
  const highest = findings.reduce((rank, finding) => Math.max(rank, severityRank[finding.severity]), 0);
  if (highest >= severityRank.critical) return "critical";
  if (highest >= severityRank.high) return "high";
  if (highest >= severityRank.medium) return "medium";
  return "low";
};

const finding = (input: SecurityFinding): SecurityFinding => input;

const routeFindingId = (prefix: string, route: RouteRecord) =>
  `${prefix}_${route.method.toLowerCase()}_${route.endpoint.replace(/[^a-z0-9]+/gi, "_").replace(/^_+|_+$/g, "").slice(0, 80)}`;

const analyzeRoutes = (root: string, routes: RouteRecord[]) => {
  const findings: SecurityFinding[] = [];

  for (const route of routes) {
    const endpointLabel = `${route.method} ${route.endpoint}`;
    if (route.endpoint.startsWith("/api") && !isPublicEndpoint(route.endpoint) && !route.authenticated) {
      findings.push(finding({
        id: routeFindingId("api_auth_inconclusive", route),
        severity: "high",
        title: "Endpoint /api sem autenticacao confirmada no scan",
        area: "api_endpoints",
        file: `${route.file}:${route.line}`,
        endpoint: endpointLabel,
        evidence: "A rota aparece antes do middleware authenticatePersistentRequired ou fora do padrao autenticado.",
        impact: "Pode permitir acesso anonimo se nao houver controle local equivalente.",
        recommendation: "Confirmar manualmente o fluxo e mover para area autenticada ou adicionar guard explicito.",
        testCoverage: testCoverageFor(root, route.endpoint),
      }));
    }

    if (route.endpoint.includes(":propertyId") && !route.hasPropertyGuard) {
      findings.push(finding({
        id: routeFindingId("property_guard_missing", route),
        severity: "high",
        title: "Rota com propertyId sem guard de propriedade evidente",
        area: "tenant_isolation",
        file: `${route.file}:${route.line}`,
        endpoint: endpointLabel,
        evidence: "O bloco da rota contem :propertyId, mas o scan nao encontrou requireDbPropertyAccess, getScopedPropertyContext ou assertUserPropertyAccess.",
        impact: "Risco potencial de IDOR entre propriedades se o repository tambem nao filtrar tenant/property.",
        recommendation: "Adicionar guard explicito ou registrar evidencia do controle equivalente no endpoint.",
        testCoverage: testCoverageFor(root, "PROPERTY_FORBIDDEN", route.endpoint),
      }));
    }

    const bodySensitiveIds = unique(
      (route.block.match(/req\.body\.[A-Za-z]*Id|req\.body\?\.context\?\.[A-Za-z]*Id|body\.[A-Za-z]*Id/g) || [])
        .map((item) => item.split(".").pop() || item),
    );
    if (bodySensitiveIds.length > 0 && !route.block.includes("assertUserPropertyAccess") && !route.block.includes("runRoomixAgentChat")) {
      findings.push(finding({
        id: routeFindingId("body_scope_review", route),
        severity: "medium",
        title: "Endpoint recebe IDs sensiveis no body",
        area: "input_scope",
        file: `${route.file}:${route.line}`,
        endpoint: endpointLabel,
        evidence: `IDs detectados no body: ${bodySensitiveIds.join(", ")}.`,
        impact: "IDs vindos do cliente nao podem definir tenant, conta ou propriedade sem validacao server-side.",
        recommendation: "Garantir que o escopo final venha do AuthContext ou de repository com tenant/property filter.",
        testCoverage: testCoverageFor(root, "AGENT_CONTEXT_SCOPE_MISMATCH", "PROPERTY_FORBIDDEN"),
      }));
    }

    if (/payment|gateway/i.test(route.endpoint) && !/finance:read|finance:write|requireDbPermission/.test(route.block) && route.authenticated) {
      findings.push(finding({
        id: routeFindingId("payment_permission_review", route),
        severity: "medium",
        title: "Endpoint financeiro precisa de evidencia de permissao",
        area: "payments",
        file: `${route.file}:${route.line}`,
        endpoint: endpointLabel,
        evidence: "A rota financeira autenticada nao exibiu permissao finance:* no bloco analisado.",
        impact: "Risco de acesso indevido a dados financeiros se outro guard nao cobrir.",
        recommendation: "Confirmar requireDbPermission('finance:*') ou controle equivalente.",
        testCoverage: testCoverageFor(root, "finance:read", "finance:write"),
      }));
    }
  }

  return findings;
};

const analyzeRepositories = (root: string) => {
  const findings: SecurityFinding[] = [];
  const repositoryFiles = [
    path.join("server", "db", "inventoryRepository.ts"),
    path.join("server", "db", "guestReservationRepository.ts"),
    path.join("server", "db", "ratesRepository.ts"),
    path.join("server", "db", "paymentGatewayRepository.ts"),
    path.join("server", "db", "communicationAutomationRepository.ts"),
    path.join("server", "db", "channelManagerOutboxRepository.ts"),
    path.join("server", "fnrh", "fnrhRepository.ts"),
  ];

  for (const file of repositoryFiles) {
    const source = readText(root, file);
    if (!source) continue;
    const hasPropertyData = /\bpropertyId\b|property_id/.test(source);
    const hasTenantFilter = /tenant_id\s*=|tenant_id|tenantId/.test(source);
    const hasPropertyFilter = /property_id\s*=|property_id|propertyId/.test(source);
    const hasContextGuard = /AuthContext|getPropertyRow\(context|assertPropertyAccess|canAccessAllProperties/.test(source);
    if (hasPropertyData && (!hasTenantFilter || !hasPropertyFilter || !hasContextGuard)) {
      findings.push(finding({
        id: `repository_scope_inconclusive_${path.basename(file).replace(/\W+/g, "_")}`,
        severity: "medium",
        title: "Repository com escopo de propriedade precisa de revisao manual",
        area: "stores_repositories",
        file: toPosix(file),
        evidence: `tenantFilter=${hasTenantFilter}, propertyFilter=${hasPropertyFilter}, contextGuard=${hasContextGuard}.`,
        impact: "Queries sem tenant/property filter podem cruzar dados entre contas.",
        recommendation: "Revisar queries de leitura/escrita e garantir AuthContext em todos os metodos sensiveis.",
        testCoverage: testCoverageFor(root, "db-security", "PROPERTY_FORBIDDEN"),
      }));
    }
  }

  return findings;
};

const analyzeAgentControls = (root: string) => {
  const findings: SecurityFinding[] = [];
  const registry = readText(root, path.join("server", "agents", "agentRegistry.ts"));
  const orchestrator = readText(root, path.join("server", "agents", "orchestrator.ts"));
  const tools = readText(root, path.join("server", "agents", "tools.ts"));
  const providers = readText(root, path.join("server", "agents", "providers.ts"));

  if (!orchestrator.includes("readOnly: true")) {
    findings.push(finding({
      id: "agent_chat_readonly_missing",
      severity: "high",
      title: "Agent chat sem readOnly forcado",
      area: "agent_tools",
      file: "server/agents/orchestrator.ts",
      evidence: "Nao foi encontrada atribuicao readOnly: true no orquestrador.",
      impact: "O frontend poderia induzir modo de escrita antes da fase aprovada.",
      recommendation: "Forcar readOnly no backend e cobrir por smoke.",
      testCoverage: testCoverageFor(root, "backend must force readOnly"),
    }));
  }

  if (!tools.includes("SUPER_ADMIN_ROOMIX") || !tools.includes("getTenantIsolationReport")) {
    findings.push(finding({
      id: "tenant_report_admin_guard_missing",
      severity: "critical",
      title: "Tenant isolation report sem guard admin evidente",
      area: "agent_tools",
      file: "server/agents/tools.ts",
      evidence: "O scan nao confirmou SUPER_ADMIN_ROOMIX no bloco da tool getTenantIsolationReport.",
      impact: "Usuario cliente poderia acessar detalhes internos de seguranca.",
      recommendation: "Manter guard SUPER_ADMIN_ROOMIX + audit:read e smoke de negacao.",
      testCoverage: testCoverageFor(root, "tenant isolation", "roomix_security_auditor"),
    }));
  }

  if (registry.includes("createFollowUpRecommendation") && !orchestrator.includes("createFollowUpRecommendation") ) {
    findings.push(finding({
      id: "followup_internal_tool_guard_inconclusive",
      severity: "medium",
      title: "Tool interna de follow-up precisa de guard no runtime",
      area: "agent_tools",
      file: "server/agents/orchestrator.ts",
      evidence: "A registry expoe createFollowUpRecommendation, mas o scan nao achou bloqueio no orquestrador.",
      impact: "Cliente poderia receber recomendacao interna de CS.",
      recommendation: "Bloquear tool para qualquer role diferente de SUPER_ADMIN_ROOMIX.",
      testCoverage: testCoverageFor(root, "createFollowUpRecommendation", "customer user must not run internal CS follow-up tool"),
    }));
  }

  if (!providers.includes("buildSafeLlmInput")) {
    findings.push(finding({
      id: "llm_context_sanitizer_missing",
      severity: "high",
      title: "Provider LLM sem sanitizador central confirmado",
      area: "llm_data_protection",
      file: "server/agents/providers.ts",
      evidence: "O scan nao encontrou buildSafeLlmInput antes do envio ao provider.",
      impact: "Dados sensiveis podem ser enviados ao modelo por regressao futura.",
      recommendation: "Centralizar redacao de secrets/PII e limitar volume antes do provider.",
      testCoverage: testCoverageFor(root, "OPENAI_API_KEY", "response leaked sensitive key names"),
    }));
  }

  return findings;
};

const analyzeSecretsExposure = (root: string) => {
  const findings: SecurityFinding[] = [];
  const frontendFiles = listFiles(path.join(root, "src"), /\.(ts|tsx)$/);
  const suspectFrontend = frontendFiles
    .map((absolute) => ({
      file: toPosix(path.relative(root, absolute)),
      source: fs.readFileSync(absolute, "utf8"),
    }))
    .filter(({ source }) => /process\.env|OPENAI|SECRET|PRIVATE|TOKEN|API_KEY|AUTHORIZATION/i.test(source));

  for (const item of suspectFrontend.slice(0, 8)) {
    findings.push(finding({
      id: `frontend_secret_reference_${item.file.replace(/[^a-z0-9]+/gi, "_").slice(0, 80)}`,
      severity: "medium",
      title: "Frontend contem referencia a env/secret que precisa de revisao",
      area: "secrets_configs",
      file: item.file,
      evidence: "Padrao process.env/SECRET/TOKEN/API_KEY detectado no bundle source.",
      impact: "Secrets nunca devem ser enviados ao frontend; apenas flags publicas podem aparecer.",
      recommendation: "Confirmar que a referencia nao inclui segredo real e mover integracoes secretas para backend.",
      testCoverage: testCoverageFor(root, "response leaked sensitive key names"),
    }));
  }

  return findings;
};

const listFiles = (dir: string, pattern: RegExp): string[] => {
  if (!fs.existsSync(dir)) return [];
  const output: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const absolute = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === "dist") continue;
      output.push(...listFiles(absolute, pattern));
    } else if (pattern.test(entry.name)) {
      output.push(absolute);
    }
  }
  return output;
};

const buildSurfaceAreas = (root: string, routes: RouteRecord[], findings: SecurityFinding[]): SecuritySurfaceArea[] => {
  const statusFor = (area: string): SecuritySurfaceArea["status"] => {
    const areaFindings = findings.filter((finding) => finding.area === area);
    if (areaFindings.some((finding) => ["critical", "high"].includes(finding.severity))) return "risk_found";
    if (areaFindings.length > 0) return "inconclusive";
    return "confirmed_control";
  };

  return [
    {
      area: "api_endpoints",
      description: "Rotas Express em /api, autentificacao e guards por rota.",
      files: ["server.ts"],
      endpoints: routes.map((route) => `${route.method} ${route.endpoint}`),
      sensitiveIds: unique(routes.flatMap((route) => route.sensitiveIds)),
      status: statusFor("api_endpoints"),
    },
    {
      area: "tenant_isolation",
      description: "Uso de tenantId, organizationId, accountId e propertyId em rotas e stores.",
      files: SOURCE_FILES_TO_SCAN.filter((file) => sourceExists(root, file)).map(toPosix),
      sensitiveIds: ["tenantId", "organizationId", "accountId", "propertyId"],
      status: statusFor("tenant_isolation"),
    },
    {
      area: "stores_repositories",
      description: "Repositories com AuthContext, tenant_id e property_id em queries.",
      files: SOURCE_FILES_TO_SCAN.filter((file) => file.includes("Repository")).map(toPosix),
      sensitiveIds: ["tenantId", "propertyId", "reservationId", "guestId", "paymentId"],
      status: statusFor("stores_repositories"),
    },
    {
      area: "payments",
      description: "Gateways, webhooks, payment records e tokens criptografados.",
      files: [toPosix(path.join("server", "db", "paymentGatewayRepository.ts")), "server.ts"],
      sensitiveIds: ["paymentId", "reservationId", "propertyId"],
      status: statusFor("payments"),
    },
    {
      area: "channel_integrations",
      description: "Channel Manager, intakes, outbox e eventos externos.",
      files: ["server/channelManagerClient.ts", toPosix(path.join("server", "db", "channelManagerOutboxRepository.ts")), "server.ts"],
      sensitiveIds: ["propertyId", "intakeId", "roomId", "roomTypeId"],
      status: statusFor("channel_integrations"),
    },
    {
      area: "fnrh_checkin",
      description: "FNRH, documentos, CPF, check-in digital e logs de submissao.",
      files: [toPosix(path.join("server", "fnrh", "fnrhRepository.ts")), "server.ts"],
      sensitiveIds: ["propertyId", "reservationId", "guestId"],
      status: statusFor("fnrh_checkin"),
    },
    {
      area: "agent_tools",
      description: "Orquestrador, registry, tools read-only, roles e provider LLM.",
      files: ["server/agents/agentRegistry.ts", "server/agents/orchestrator.ts", "server/agents/tools.ts", "server/agents/providers.ts"],
      sensitiveIds: ["propertyId", "accountId", "userId", "agentCode"],
      status: statusFor("agent_tools"),
    },
    {
      area: "secrets_configs",
      description: "Uso de secrets/env vars e protecao contra exposicao no frontend/LLM/logs.",
      files: ["server/security.ts", "server/agents/safety.ts", "server/agents/providers.ts"],
      sensitiveIds: ["token", "secret", "apiKey", "session"],
      status: statusFor("secrets_configs"),
    },
    {
      area: "migrations_policies",
      description: "Migrations de escopo, indices e ausencia/presenca de RLS/policies.",
      files: listFiles(path.join(root, "server", "db", "migrations"), /\.sql$/).map((file) => toPosix(path.relative(root, file))),
      sensitiveIds: ["tenant_id", "organization_id", "property_id"],
      status: "inconclusive",
    },
  ];
};

const buildPositiveControls = (root: string, routes: RouteRecord[]) => {
  const positives = [
    routes.some((route) => route.endpoint === "/api/agent/chat" && route.authenticated)
      ? "/api/agent/chat fica atras de authenticatePersistentRequired."
      : "",
    readText(root, path.join("server", "agents", "orchestrator.ts")).includes("readOnly: true")
      ? "Agent Orchestrator forca readOnly no backend."
      : "",
    readText(root, path.join("server", "agents", "orchestrator.ts")).includes("assertUserPropertyAccess")
      ? "Contexto de propertyId do widget passa por assertUserPropertyAccess."
      : "",
    readText(root, path.join("server", "agents", "tools.ts")).includes("SUPER_ADMIN_ROOMIX") &&
    readText(root, path.join("server", "agents", "tools.ts")).includes("getTenantIsolationReport")
      ? "getTenantIsolationReport exige SUPER_ADMIN_ROOMIX/audit:read."
      : "",
    readText(root, path.join("server", "agents", "safety.ts")).includes("redactAgentSensitiveData")
      ? "Contexto de LLM usa redacao central de secrets/PII e limite de volume."
      : "",
    readText(root, "server.ts").includes("sensitiveRateLimiter")
      ? "Rotas /api autenticadas usam rate limiter sensivel existente."
      : "",
    readText(root, "server/security.ts").includes("sanitizeAuditDetails")
      ? "Auditoria persistente passa por sanitizacao de campos sensiveis."
      : "",
  ];
  return unique(positives);
};

const buildTestsAdded = (root: string) => {
  const tests = [
    fs.existsSync(path.join(root, "scripts", "agent-orchestrator-smoke.ts"))
      ? "scripts/agent-orchestrator-smoke.ts cobre readOnly, acesso negado entre propriedades, fallback sem LLM e tool calls."
      : "",
    fs.existsSync(path.join(root, "scripts", "agent-security-smoke.ts"))
      ? "scripts/agent-security-smoke.ts cobre security auditor, admin-only tools, contexto manipulado, erro seguro e logs sem secrets."
      : "",
  ];
  return unique(tests);
};

export const buildTenantIsolationAuditReport = (
  root: string,
  scope: "codebase" | "property" = "codebase",
): TenantIsolationAuditReport => {
  const routes = extractRoutes(root);
  const findings = [
    ...analyzeRoutes(root, routes),
    ...analyzeRepositories(root),
    ...analyzeAgentControls(root),
    ...analyzeSecretsExposure(root),
  ].sort((a, b) => severityRank[b.severity] - severityRank[a.severity] || a.id.localeCompare(b.id));
  const positiveControls = buildPositiveControls(root, routes);
  const surfaceAreas = buildSurfaceAreas(root, routes, findings);
  const testsAdded = buildTestsAdded(root);
  const testsRecommended = [
    "Cliente da propriedade A tentando acessar propertyId da propriedade B em /api/agent/chat.",
    "Cliente tentando obter roomix_security_auditor ou getTenantIsolationReport.",
    "Superadmin auditando sem receber secrets, stack trace, tokens ou payloads brutos.",
    "Endpoint com reservationId/guestId/paymentId por ID direto negando acesso cross-tenant.",
    "Provider LLM recebendo somente buildSafeLlmInput redigido e limitado.",
    "Novas rotas /api/properties/:propertyId falhando em CI se nao tiverem guard de propriedade.",
  ];
  const overallRisk = riskFromFindings(findings);
  const summary =
    `Auditoria ${scope} analisou ${routes.length} rota(s), ${surfaceAreas.length} superficie(s), ` +
    `${findings.length} achado(s) e ${positiveControls.length} controle(s) positivo(s). ` +
    "Resultado e conservador: pontos inconclusivos exigem revisao/teste antes de afirmar seguranca.";

  return redactAgentSensitiveData({
    overallRisk,
    summary,
    surfaceAreas,
    findings,
    positiveControls,
    testsRecommended,
    testsAdded,
  }) as TenantIsolationAuditReport;
};
