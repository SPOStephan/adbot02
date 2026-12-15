// Guards customer-facing copy against developer jargon and internal vendor names.
//
// Only user-visible text is checked: JSX text and string/template literals that
// read like a sentence (contain whitespace and lowercase letters). Enum-like
// values such as "ALLOW" or "FREEZE_WRITES" used in code stay allowed.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const root = join(fileURLToPath(new URL(".", import.meta.url)), "..");

const CUSTOMER_FILES = [
  "src/app/dashboard/page.tsx",
  "src/app/dashboard/autonomie/page.tsx",
  "src/app/dashboard/tracking/page.tsx",
  "src/app/dashboard/domains/page.tsx",
  "src/app/dashboard/chatgpt-ads/page.tsx",
  "src/app/login/page.tsx",
  "src/app/registrieren/page.tsx",
  "src/lib/dashboard/page-copy.ts",
  "src/lib/dashboard/load-customer-dashboard.ts",
  "src/lib/help/lead-funnel-setup.ts",
  "src/lib/meta/conversions-api.ts",
  "src/components/AutomationControlCenter.tsx",
  "src/components/AutomationScopeManager.tsx",
  "src/components/AutomationBudgetCanaryManager.tsx",
  "src/components/AutomationBoostSettings.tsx",
  "src/components/AutomationOnboardingControls.tsx",
  "src/components/TrafficLaunchCanary.tsx",
  "src/components/LeadLaunchCanary.tsx",
  "src/components/CampaignGoalPicker.tsx",
  "src/components/MetaAdDeliveryFields.tsx",
  "src/lib/meta/ad-delivery.ts",
  "src/lib/meta/campaign-goal.ts",
  "src/app/dashboard/traffic-launch/page.tsx",
  "src/components/ContentCandidateBoostControls.tsx",
  "src/components/MetaCampaignOverview.tsx",
  "src/components/MetaContentSyncPanel.tsx",
  "src/components/MetaSyncButton.tsx",
  "src/components/MetaPixelBinding.tsx",
  "src/components/MediaLibraryClient.tsx",
  "src/components/CreativePickerModal.tsx",
  "src/components/MetaAdPreviewGallery.tsx",
  "src/components/CustomDomainBinding.tsx",
  "src/components/CrossPlatformStrategyPlanner.tsx",
  "src/components/OpenAIAdsConnectionForm.tsx",
];

const JARGON = [
  /fail-closed/i,
  /Schreibscope/i,
  /Readiness/i,
  /\bPolicy\b|-Policy\b|Policy-/,
  /Kill-Switch/i,
  /FREEZE_WRITES|PAUSE_MANAGED|\bALLOW\b/,
  // Upper-case confirmation phrases (e.g. „CANARY VORBEREITEN“) are typed tokens the server checks.
  /Canary/,
  /Blueprint/i,
  /Payload/i,
  /Fingerprint/i,
  /\bHELD\b/,
  /Read-back|Readback/i,
  /reconcil/i,
  /Executor/i,
  /Planner/i,
  /\bRPC\b/,
  /\bSQL\b|Migration \d/,
  /Supabase|Vercel|Next\.js/i,
  /Control[- ]Plane|Control Center/i,
  /\bLease\b|Read-Lease/i,
  /Snapshot/i,
  /idempotent|tenantgebunden|immutable|atomar/i,
  /Materializ|materialisiert/i,
  /\bAd Sets?\b|\bAdSet\b/,
  /ads_management/,
  /Dynamic Creative/i,
  /Conversions API|\bCAPI\b/,
  /Events-Manager-Token|Connection-Token/i,
  /Advertiser API|OAuth/i,
  /Budget-?Owner|Budgetowner/i,
  /EUR-Caps?|EUR only/,
  /Cooldown/i,
];

// Stored reasons and protocol-only constants are not shown verbatim.
const IGNORED_PROPERTIES = new Set(["reason"]);
const IGNORED_VARIABLES = new Set([
  "PROTOCOL_APPROVE_REASON",
  "CAPI_PROBE_CONTENT_NAME",
]);

function isSentence(text) {
  return /\s/.test(text.trim()) && /[a-zäöüß]/.test(text);
}

function ignoredContext(node) {
  for (let current = node.parent; current; current = current.parent) {
    if (
      ts.isPropertyAssignment(current) &&
      ts.isIdentifier(current.name) &&
      IGNORED_PROPERTIES.has(current.name.text)
    ) {
      return true;
    }
    if (
      ts.isVariableDeclaration(current) &&
      ts.isIdentifier(current.name) &&
      IGNORED_VARIABLES.has(current.name.text)
    ) {
      return true;
    }
    if (
      ts.isCallExpression(current) &&
      ts.isPropertyAccessExpression(current.expression) &&
      ts.isIdentifier(current.expression.expression) &&
      current.expression.expression.text === "console"
    ) {
      return true;
    }
    if (ts.isImportDeclaration(current) || ts.isExportDeclaration(current)) {
      return true;
    }
    // Regex tests against stored values are logic, not copy.
    if (ts.isRegularExpressionLiteral(current)) {
      return true;
    }
  }
  return false;
}

function collectCopy(fileName, source) {
  const sourceFile = ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    true,
    fileName.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const texts = [];

  function push(node, text) {
    if (!isSentence(text) || ignoredContext(node)) return;
    const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart());
    texts.push({ line: line + 1, text: text.replace(/\s+/g, " ").trim() });
  }

  function visit(node) {
    if (ts.isJsxText(node)) {
      push(node, node.text);
    } else if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node)
    ) {
      push(node, node.text);
    } else if (ts.isTemplateExpression(node)) {
      push(
        node,
        [node.head.text, ...node.templateSpans.map((span) => span.literal.text)].join(""),
      );
    }
    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return texts;
}

const findings = [];

for (const relativePath of CUSTOMER_FILES) {
  const source = await readFile(join(root, relativePath), "utf8");
  for (const { line, text } of collectCopy(relativePath, source)) {
    for (const pattern of JARGON) {
      if (pattern.test(text)) {
        findings.push(`${relativePath}:${line} ${pattern} → "${text.slice(0, 140)}"`);
      }
    }
  }
}

assert.deepEqual(
  findings,
  [],
  `Kundentexte enthalten Entwickler-Jargon:\n${findings.join("\n")}`,
);

// Sanity check: the extractor really sees customer copy.
const sample = collectCopy(
  "sample.tsx",
  'const a = <p>Adbot bleibt fail-closed</p>; const b = "ALLOW";',
);
assert.equal(sample.length, 1);
assert.ok(JARGON.some((pattern) => pattern.test(sample[0].text)));

console.log(`customer copy jargon guard OK (${CUSTOMER_FILES.length} files)`);
