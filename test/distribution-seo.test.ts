import { PRO_URL } from "../src/checkout";
import { samplePacks } from "../src/sample-packs";
import registry from "../server.json";
import { describe, expect, it } from "vitest";
import { env, exports } from "cloudflare:workers";
import {
  CLEARINVOICE_CANONICAL_ORIGIN,
  CLEARINVOICE_INDEXNOW_KEY,
  CLEARINVOICE_SITEMAP_ENTRIES,
  buildMcpServerCard,
} from "../src/distribution";

function extractJsonLd(html: string): any {
  const match = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html);
  expect(match).not.toBeNull();
  return JSON.parse(match![1]);
}

describe("Owned-Rail SEO Landing Pages, MCP Registry Discovery, llms.txt & IndexNow", () => {
  it("offers a free setup check from the docs without tracking an upgrade", async () => {
    const html = await (await exports.default.fetch(CLEARINVOICE_CANONICAL_ORIGIN + "/docs")).text();
    const link = html.match(/<a [^>]*href="\/setup#intake"[^>]*>[\s\S]*?<\/a>/)?.[0];
    expect(link).toContain("Request a free redacted-sample setup check");
    expect(link).toContain("within one business day");
    expect(link).not.toMatch(/upgrade|data-ops-stage/);
  });

  it.each(["/", "/docs"])("GET %s links to the ClearInvoice EU connector on Glama", async (path) => {
    const res = await exports.default.fetch(CLEARINVOICE_CANONICAL_ORIGIN + path);
    expect(res.status).toBe(200);
    const url = "https://glama.ai/mcp/connectors/io.github.nsangwan/clearinvoice-eu";
    expect(await res.text()).toContain(`<a href="${url}" target="_blank" rel="noopener noreferrer">`);
  });

  it("publishes a concise v1.0.3 registry entry", () => {
    expect(registry.version).toBe("1.0.3");
    expect(registry.websiteUrl).toBe("https://clearinvoice.pistacks.com");
    expect(registry.remotes[0].url).toBe("https://clearinvoice.pistacks.com/mcp");
    expect(registry.icons[0].src).toBe("https://clearinvoice.pistacks.com/icon.svg");
    expect(registry.description.length).toBeLessThanOrEqual(100);
    expect(registry.description).toMatch(/KoSIT.*veraPDF.*6 native vendor mappers/);
  });

  it.each(["GET", "HEAD"])("redirects legacy %s requests preserving path and query", async (method) => {
    const path = "/docs/a%20b?ref=a%2Fb&ref=two";
    const res = await exports.default.fetch("https://clearinvoice.preps.in" + path, {
      method,
      redirect: "manual",
    });
    expect(res.status).toBe(301);
    expect(res.headers.get("Location")).toBe("https://clearinvoice.pistacks.com" + path);
  });

  it.each(["clearinvoice.preps.in", "clearinvoice.pistacks.com"])(
    "accepts MCP and API posts directly on %s",
    async (host) => {
      const post = (path: string, payload: object) =>
        exports.default.fetch(`https://${host}${path}`, {
          method: "POST",
          redirect: "manual",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
      const init = await post("/mcp", { jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
      expect(init.status).toBe(200);
      expect(await init.json()).toMatchObject({ id: 1, result: { serverInfo: { version: "1.0.3" } } });
      const key = await post("/api/v1/keys", { label: "Domain transition" });
      expect(key.status).toBe(201);
    }
  );

  it.each(["/", "/support", "/pricing"])("links to the publisher from %s", async (path) => {
    const res = await exports.default.fetch(CLEARINVOICE_CANONICAL_ORIGIN + path);
    const html = await res.text();
    expect(html).toContain('href="https://hub.pistacks.com"');
    if (path === "/support") expect(html).toContain("mailto:hello@pistacks.com");
  });

  it("links the vendor page and publishes validation evidence and both licenses", async () => {
    const home = await exports.default.fetch(CLEARINVOICE_CANONICAL_ORIGIN);
    expect(await home.text()).toContain('href="/white-label"');
    const page = await exports.default.fetch(CLEARINVOICE_CANONICAL_ORIGIN + "/white-label");
    const html = await page.text();
    for (const term of ["KoSIT 1.6.3", "Mustang-CLI 2.27.0", "0 failed clauses", "€2,000–€10,000/yr", "$49/mo", "humanInputGaps"]) {
      expect(html).toContain(term);
    }
    const results = /href="data:application\/json;charset=utf-8,([^"]+)"/.exec(html);
    const report = JSON.parse(decodeURIComponent(results![1]));
    expect(Object.keys(report.completedSamples)).toHaveLength(6);
    for (const sample of Object.values(report.completedSamples)) {
      expect(sample).toMatchObject({
        "UBL 2.1": { assessment: "accept" },
        "UN/CEFACT CII": { assessment: "accept" },
        "Factur-X PDF/A-3b": { failedRules: 0, failedChecks: 0 },
      });
    }
  });

  it("attributes each white-label CTA once through the delegated beacon", async () => {
    const html = await (await exports.default.fetch(CLEARINVOICE_CANONICAL_ORIGIN + "/white-label")).text();
    expect(html).toContain("https://ops.pistacks.com/beacon.js");
    const links = html.match(/<a [^>]*>/g) ?? [];
    const pilots = links.filter(tag => tag.includes('href="/setup?package=white-label-pilot#intake"'));
    expect(pilots).toHaveLength(2);
    expect(html).toContain(pilots[0] + "Start a free 50-invoice pilot →</a>");
    expect(html).toContain(pilots[1] + "Request a free 50-invoice pilot →</a>");
    expect(html).not.toMatch(/<a [^>]*class="cta-btn[^"]*"[^>]*href="mailto:/);
    for (const [index, context] of ["pilot_hero", "pilot_plan"].entries()) {
      expect(pilots[index]).toContain('data-ops-stage="lead_intent"');
      expect(pilots[index]).toContain(`data-ops-context="whitelabel:${context}"`);
      expect(pilots[index]).not.toMatch(/upgrade_click|data-ops-upgrade/);
    }
    const setup = links.filter(tag => tag.includes('href="/setup#intake"'));
    expect(setup).toHaveLength(1);
    expect(setup[0]).toContain('data-ops-stage="lead_intent" data-ops-context="whitelabel:setup_intake"');
    expect(html).toContain('href="/pricing">View Pro pricing →</a>');
    expect(links.join(" ")).not.toMatch(/href="https?:\/\/[^/"]*polar\.sh\//i);
    expect(html).not.toContain('data-checkout="pro"');
    expect(html).not.toContain("setup_click");
    expect(html).not.toContain('getElementById("setup-link")');
  });

  it("distinguishes verified packs from live demos in white-label discovery metadata", async () => {
    const read = async (path: string) => (await exports.default.fetch(CLEARINVOICE_CANONICAL_ORIGIN + path)).text();
    const html = await read("/white-label");
    const app = extractJsonLd(html)["@graph"][0];
    const licensing = (await read("/llms.txt")).split("\n").find(line => line.includes("/white-label)"));
    expect(samplePacks).toHaveLength(22);
    expect(app.publisher.hasOfferCatalog.numberOfItems).toBe(22);
    expect(app.publisher.hasOfferCatalog.itemListElement).toEqual(samplePacks.map(({ vendor, slug }) =>
      expect.objectContaining({ name: vendor, url: CLEARINVOICE_CANONICAL_ORIGIN + "/samples/" + slug })));
    expect(app.description).toContain("22 KoSIT/veraPDF-verified vendor sample packs");
    expect(app.description).toContain("6 live JSON mappers");
    expect(html).not.toContain("Test six vendor payloads live");
    expect(licensing).toContain("22 verified vendor sample packs");
    expect(licensing).toContain("Stripe");
    for (const { vendor } of samplePacks) {
      expect(app.featureList).toContain(vendor);
      expect(licensing).toContain(vendor);
    }
    expect(app.featureList).toEqual(expect.arrayContaining([
      "XRechnung 3.0.2 (UBL & CII)", "Factur-X / ZUGFeRD PDF/A-3b", "Peppol BIS Billing 3.0",
    ]));
    expect(new Set(app.featureList).size).toBe(app.featureList.length);
  });

  it("shows agency samples, mandate dates and service limits in the white-label intro", async () => {
    const html = await (await exports.default.fetch(CLEARINVOICE_CANONICAL_ORIGIN + "/white-label")).text();
    const intro = html.split('<section class="intro">')[1].split("</section>")[0];
    for (const term of [
      'href="/samples/freshbooks"', 'href="/samples/exact-online"', 'href="/samples/woocommerce"', 'href="/samples/odoo"', 'href="/samples/shopify"', 'href="/samples"', "22 verified vendor sample packs",
      "JSON report · 6 completed samples", "Germany", "Jan 1, 2027", "€800,000", "France", "Sept 1, 2026",
      "Sept 1, 2027", "Belgium", "einvoice.belgium.be", "Jan 1, 2026", "Peppol BIS Billing 3.0",
      "not a French Plateforme Agréée (PA, formerly PDP)", "not a certified Peppol Access Point",
      "not legal or tax advice", "Public demo samples use fictitious company identifiers for reproducibility.",
    ]) expect(intro).toContain(term);
  });

  it("40. renders /stripe-to-xrechnung, /shopify-to-zugferd, /factur-x-validator, and /pricing with canonicals, JSON-LD, 1-click samples & Polar CTA", async () => {
    const routes = [
      {
        path: "/white-label",
        expectedSampleHref: "/setup?package=white-label-pilot#intake",
        keyword: "Test a Vendor Payload Live",
      },
      {
        path: "/stripe-to-xrechnung",
        expectedSampleHref: "/?sample=stripe&amp;profile=XRECHNUNG",
        keyword: "XRechnung 3.0",
      },
      {
        path: "/shopify-to-zugferd",
        expectedSampleHref: "/?sample=shopify&amp;profile=FACTUR-X",
        keyword: "factur-x.xml",
      },
      {
        path: "/factur-x-validator",
        expectedSampleHref: "/?sample=broken-xml&amp;profile=XRECHNUNG",
        keyword: "41",
      },
      {
        path: "/pricing",
        expectedSampleHref: 'href="/"',
        keyword: "$49",
      },
    ];

    for (const r of routes) {
      const res = await exports.default.fetch(`https://clearinvoice.pistacks.com${r.path}`);
      expect(res.status).toBe(200);
      expect(res.headers.get("Content-Type")).toContain("text/html");
      const html = await res.text();

      expect(html).toContain('lang="en"');
      expect(html).toContain(`<link rel="canonical" href="${CLEARINVOICE_CANONICAL_ORIGIN}${r.path}">`);
      expect(html).toContain('property="og:title"');
      expect(html).toContain(r.expectedSampleHref);
      expect(html).toContain(r.keyword);
      if (r.path === "/white-label") expect(html).not.toContain(PRO_URL);
      else expect(html).toContain(PRO_URL);

      const ld = extractJsonLd(html);
      const types = ld["@graph"].map((node: any) => node["@type"]);
      expect(types).toContain("SoftwareApplication");
      expect(types).toContain("FAQPage");
    }
  });

  it("41. renders native German /de/e-rechnung-generator with lang=de, SoftwareApplication + FAQPage JSON-LD, and Jan 2027 mandate guidance", async () => {
    const res = await exports.default.fetch("https://clearinvoice.pistacks.com/de/e-rechnung-generator");
    expect(res.status).toBe(200);
    const html = await res.text();

    expect(html).toContain('<html lang="de">');
    expect(html).toContain('property="og:locale" content="de_DE"');
    expect(html).toContain(
      `<link rel="canonical" href="${CLEARINVOICE_CANONICAL_ORIGIN}/de/e-rechnung-generator">`
    );
    expect(html).toContain("E-Rechnung Generator &amp; Validator ab Januar 2027");
    expect(html).toContain("800.000");
    expect(html).toContain("/?sample=stripe&amp;profile=XRECHNUNG");
    expect(html).toContain(PRO_URL);

    const ld = extractJsonLd(html);
    const faqNode = ld["@graph"].find((n: any) => n["@type"] === "FAQPage");
    expect(faqNode.mainEntity.length).toBeGreaterThanOrEqual(3);
  });

  it("42. includes canonical and OpenGraph metadata on /, /privacy, and /terms", async () => {
    for (const path of ["/", "/privacy", "/terms"]) {
      const res = await exports.default.fetch(`https://clearinvoice.pistacks.com${path}`);
      expect(res.status).toBe(200);
      const html = await res.text();
      expect(html).toContain(`<link rel="canonical" href="${CLEARINVOICE_CANONICAL_ORIGIN}${path}">`);
      expect(html).toContain('property="og:url"');
    }
  });

  it("43. serves GET /.well-known/mcp.json and GET /mcp.json with CORS *, PiStack publisher, and Streamable HTTP tools", async () => {
    for (const path of ["/.well-known/mcp.json", "/mcp.json"]) {
      const res = await exports.default.fetch(`https://clearinvoice.pistacks.com${path}`);
      expect(res.status).toBe(200);
      expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
      expect(res.headers.get("Content-Type")).toContain("application/json");
      const manifest = (await res.json()) as any;
      expect(manifest.version).toBe(registry.version);
      expect(manifest.description).toBe(registry.description);
      expect(manifest.name).toBe("clearinvoice-eu");
      expect(manifest.publisher).toMatchObject({
        name: "PiStack",
        url: "https://hub.pistacks.com",
        supportEmail: "hello@pistacks.com",
      });
      expect(manifest.version).toBe("1.0.3");
      expect(manifest.transport.type).toBe("streamable-http");
      expect(manifest.transport.url).toBe("https://clearinvoice.pistacks.com/mcp");
      expect(manifest.authentication.freeTier.lifetimeExports).toBe(3);
      expect(manifest.authentication.proTier.priceMonthlyUsd).toBe(49);
      expect(manifest.authentication.proTier.checkoutUrl).toBe(PRO_URL);
      expect(manifest.authentication.proTier.setupUrl).toBe("https://clearinvoice.pistacks.com/setup");
      expect(manifest.serverCardUrl).toBe("https://clearinvoice.pistacks.com/.well-known/mcp/server-card.json");
      expect(manifest.tools.map((t: any) => t.name)).toEqual([
        "validate_en16931_invoice",
        "map_and_compile_einvoice",
        "explain_schematron_error",
      ]);
    }
  });

  it("43b. serves GET and HEAD /.well-known/mcp/server-card.json with CORS *, serverInfo, mcpEndpoint, live tools, Polar checkout URL & Wise invoice request", async () => {
    const res = await exports.default.fetch("https://clearinvoice.pistacks.com/.well-known/mcp/server-card.json");
    expect(res.status).toBe(200);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(res.headers.get("Content-Type")).toContain("application/json");

    const card = (await res.json()) as any;
    expect(card.serverInfo).toMatchObject({
      name: registry.name,
      title: registry.title,
      version: registry.version,
      description: registry.description,
      websiteUrl: "https://clearinvoice.pistacks.com",
    });
    expect(card.mcpEndpoint).toBe("https://clearinvoice.pistacks.com/mcp");
    expect(card.transport).toEqual({
      type: "streamable-http",
      endpoint: "https://clearinvoice.pistacks.com/mcp",
    });
    expect(card.capabilities).toEqual({ tools: { listChanged: false } });
    expect(card.pricing).toMatchObject({
      freeTier: { lifetimeExports: 3, priceUsd: 0, signupRequired: false },
      proTier: {
        name: "ClearInvoice EU Pro",
        monthlyQuota: 10000,
        priceMonthlyUsd: 49,
        checkoutUrl: PRO_URL,
      },
      setupUrl: "https://clearinvoice.pistacks.com/setup",
    });
    expect(card.pricing.wiseInvoiceRequest).toMatchObject({
      method: "POST", url: "https://clearinvoice.pistacks.com/api/v1/lead",
    });
    expect(card.tools.map((t: any) => t.name)).toEqual([
      "validate_en16931_invoice",
      "map_and_compile_einvoice",
      "explain_schematron_error",
    ]);
    for (const tool of card.tools) {
      expect(typeof tool.description).toBe("string");
      expect(tool.description.length).toBeGreaterThan(20);
    }

    const headRes = await exports.default.fetch(
      "https://clearinvoice.pistacks.com/.well-known/mcp/server-card.json",
      { method: "HEAD" }
    );
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get("Content-Type")).toContain("application/json");
    expect(headRes.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(await headRes.text()).toBe("");

    // The first-party URL also serves the Wise fallback
    const cardNoPolar = buildMcpServerCard({ ...env, POLAR_CHECKOUT_URL: "" } as Env);
    expect(cardNoPolar.pricing.proTier).toHaveProperty("checkoutUrl", PRO_URL);
    expect(cardNoPolar.pricing.setupUrl).toBe("https://clearinvoice.pistacks.com/setup");
  });

  it("44. serves GET /llms.txt and GET /llms-full.txt documenting REST endpoints, MCP tools, formats, and 41 deterministic rules", async () => {
    const llmsRes = await exports.default.fetch("https://clearinvoice.pistacks.com/llms.txt");
    expect(llmsRes.status).toBe(200);
    expect(llmsRes.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(llmsRes.headers.get("Content-Type")).toContain("text/plain");
    const llmsTxt = await llmsRes.text();
    expect(llmsTxt).toContain(`${CLEARINVOICE_CANONICAL_ORIGIN}/white-label`);
    expect(llmsTxt).toContain(`${CLEARINVOICE_CANONICAL_ORIGIN}/samples/freshbooks`);
    expect(llmsTxt).toContain("# ClearInvoice EU");
    expect(llmsTxt).toContain("XRechnung 3.0.2");
    expect(llmsTxt).toContain("ZUGFeRD 2.3");
    expect(llmsTxt).toContain("https://clearinvoice.pistacks.com/mcp");
    expect(llmsTxt).toContain("https://clearinvoice.pistacks.com/.well-known/mcp/server-card.json");
    expect(llmsTxt).toContain(PRO_URL);
    expect(llmsTxt).toContain("https://clearinvoice.pistacks.com/setup");
    expect(llmsTxt).toContain("Wise");
    expect(llmsTxt).toContain("POST https://clearinvoice.pistacks.com/api/v1/lead");
    expect(llmsTxt).toContain("validate_en16931_invoice");
    expect(llmsTxt).toContain("map_and_compile_einvoice");
    expect(llmsTxt).toContain("January 1, 2027");

    const fullRes = await exports.default.fetch("https://clearinvoice.pistacks.com/llms-full.txt");
    expect(fullRes.status).toBe(200);
    const fullTxt = await fullRes.text();
    expect(fullTxt).toContain("https://clearinvoice.pistacks.com/.well-known/mcp/server-card.json");
    expect(fullTxt).toContain("https://clearinvoice.pistacks.com/setup");
    expect(fullTxt).toContain("Complete 41-Rule Deterministic Verification Catalog");
    expect(fullTxt).toContain("BR-IBAN-MOD97");
    expect(fullTxt).toContain("BR-DE-17");
    expect(fullTxt).toContain("factur-x.xml");
    expect(fullTxt).toContain("PEPPOL-EN16931-R003");
  });

  it("45. serves /robots.txt, /sitemap.xml (with 100% reachable routes), and IndexNow key verification", async () => {
    const robotsRes = await exports.default.fetch("https://clearinvoice.pistacks.com/robots.txt");
    expect(robotsRes.status).toBe(200);
    const robotsTxt = await robotsRes.text();
    expect(robotsTxt).toContain("User-agent: OAI-SearchBot");
    expect(robotsTxt).toContain("User-agent: PerplexityBot");
    expect(robotsTxt).toContain(`Sitemap: ${CLEARINVOICE_CANONICAL_ORIGIN}/sitemap.xml`);

    const sitemapRes = await exports.default.fetch("https://clearinvoice.pistacks.com/sitemap.xml");
    expect(sitemapRes.status).toBe(200);
    expect(sitemapRes.headers.get("Content-Type")).toContain("application/xml");
    const sitemapXml = await sitemapRes.text();
    expect(sitemapXml).toContain(`<loc>${CLEARINVOICE_CANONICAL_ORIGIN}/white-label</loc>`);
    expect(sitemapXml).toContain('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">');

    for (const entry of CLEARINVOICE_SITEMAP_ENTRIES) {
      expect(sitemapXml).toContain(`<loc>${CLEARINVOICE_CANONICAL_ORIGIN}${entry.path}</loc>`);
      const pageCheck = await exports.default.fetch(`https://clearinvoice.pistacks.com${entry.path}`);
      expect(pageCheck.status).toBe(200);
    }

    const indexNowRes = await exports.default.fetch(
      `https://clearinvoice.pistacks.com/${CLEARINVOICE_INDEXNOW_KEY}.txt`
    );
    expect(indexNowRes.status).toBe(200);
    expect(indexNowRes.headers.get("Content-Type")).toContain("text/plain");
    expect(await indexNowRes.text()).toBe(CLEARINVOICE_INDEXNOW_KEY);
    expect(CLEARINVOICE_INDEXNOW_KEY).toMatch(/^[0-9a-f]{32}$/);
  });
});

it.each(["/stripe-to-xrechnung", "/shopify-to-zugferd", "/factur-x-validator", "/samples", "/samples/freshbooks"])(
  "offers the pack with workspace verification on %s", async path => {
    const html = await (await exports.default.fetch("https://clearinvoice.pistacks.com" + path)).text();
    expect(html).toMatch(/data-plan="pack19">\s*<a class="cta-btn" href="\/checkout\/pack19"/);
    expect(html).not.toContain(`href="${PRO_URL}"`);
    expect(html).toContain('fetch("/api/v1/quota"');
    expect(html).toContain('"?workspace_id=" + quota.workspaceId');
  }
);

describe("Interactive diagnostics and post-run checkout", () => {
  it.each([
    ["/xrechnung-leitweg-id-validator", "04011000-1234512345-06", "XRECHNUNG"],
    ["/peppol-bis-3-validator", "cbc:EndpointID", "PEPPOL-BIS-3"],
    ["/en16931-error-codes", "BR-CO-15", "BR-IBAN-MOD97"],
  ])("publishes a preloaded diagnostic at %s", async (path, sample, marker) => {
    const url = CLEARINVOICE_CANONICAL_ORIGIN + path;
    const response = await exports.default.fetch(url);
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain(`<link rel="canonical" href="${url}">`);
    expect(html).not.toContain("noindex");
    expect(html).toContain('<form id="diagnostic">');
    expect(html).toContain(sample);
    expect(html).toContain(marker);
    expect(html).toContain(path.endsWith("codes") ? "/api/v1/explain" : "/api/v1/validate");
    if (path.endsWith("codes")) {
      for (const rule of ["BR-CO-15", "BR-DE-17", "BR-S-08", "BR-IBAN-MOD97"]) {
        expect(html).toContain(`value="${rule}" formnovalidate`);
      }
    }
    expect(CLEARINVOICE_SITEMAP_ENTRIES.find(entry => entry.path === path)?.lastmod).toBe("2026-12-14");
    for (const file of ["/llms.txt", "/llms-full.txt", "/sitemap.xml"]) {
      const doc = await exports.default.fetch(CLEARINVOICE_CANONICAL_ORIGIN + file);
      expect(await doc.text()).toContain(url);
    }
  });

  it("links validation errors to editable fields and preserves missing currencies", async () => {
    const html = await (await exports.default.fetch(CLEARINVOICE_CANONICAL_ORIGIN + "/")).text();
    for (const [rule, id] of Object.entries({
      "BR-02": "ed-invoice-number", "BR-05": "ed-currency", "BR-06": "ed-seller-name",
      "BR-08": "ed-seller-country", "BR-10": "ed-buyer-country", "BR-16": "ed-lines",
    })) {
      expect(html).toContain(`"${rule}": "${id}"`);
      expect(html).toContain(`id="${id}"`);
    }
    expect(html).toContain('class="jump-field-btn" data-target-field=');
    expect(html).toContain('selectTab(document.getElementById("tab-editor"))');
    expect(html).toContain("target.focus({ preventScroll: true })");
    expect(html).toMatch(/id="ed-currency"[^>]*placeholder="EUR"/);
    expect(html).toContain('document.getElementById("ed-currency").value = inv.currencyCode ?? ""');
    expect(html).not.toContain('inv.currencyCode || "EUR"');
  });

  it("recognizes reformatted samples and clears sample status on editor and line edits", async () => {
    const html = await (await exports.default.fetch(CLEARINVOICE_CANONICAL_ORIGIN + "/")).text();
    expect(html).toContain("isSample = matchesSample(rawText)");
    expect(html).toContain("jsonPresets.includes(canonicalJson(JSON.parse(rawText)))");
    expect(html).toContain('const editorForm = document.getElementById("field-editor-form")');
    expect(html).toMatch(/function markEdited\(\) \{\s*currentIsSample = false/);
    for (const event of ["input", "change"]) {
      expect(html).toContain(`editorForm.addEventListener("${event}", markEdited)`);
    }
    expect(html.match(/isSample: currentIsSample, invoice: edited/g)).toHaveLength(2);
  });

  it("places one direct Polar CTA in verification results and tracks its context", async () => {
    const html = await (await exports.default.fetch(CLEARINVOICE_CANONICAL_ORIGIN + "/")).text();
    const panel = html.slice(html.indexOf('id="downloads"'), html.indexOf('id="setup-offer"'));
    expect(panel).toContain('id="post-run-pro" hidden');
    expect(panel).toContain("ClearInvoice EU Pro ($49/mo)");
    expect(panel).toContain(`href="${PRO_URL}" data-checkout="pro" data-ops-context="post-run-result"`);
    expect(html.match(/data-checkout="pro" data-ops-context="post-run-result"/g)).toHaveLength(1);
    expect(html).toContain(`document.querySelectorAll('[data-ops-stage="lead_intent"]').forEach(link => link.addEventListener("click", trackAction))`);
    expect(html).toContain("const stage = event.currentTarget.dataset.opsStage");
    expect(html).toContain("PiStackOps.track(stage, context)");
    expect(html).toContain("https://ops.pistacks.com/v1/beacon");
  });
});
