import { describe, it, expect } from "vitest";
import { decodeEntities, fragmentOf, isBotWall, isChromeAsset, isOjsDownloadUrl, looksLikeHtml, minePage, resolveHref, searchTerms, stripFragment, withOjsDownload } from "../src/html.js";

describe("decodeEntities", () => {
  it("expands the slashed form WordPress emits inside URLs", () => {
    expect(decodeEntities("https:&#047;&#047;public.tableau.com&#047;static&#047;images&#047;a.png")).toBe(
      "https://public.tableau.com/static/images/a.png",
    );
  });

  it("expands decimal, hexadecimal and named references", () => {
    expect(decodeEntities("a&#38;b&#x26;c&amp;d")).toBe("a&b&c&d");
  });

  it("leaves anything it does not know untouched", () => {
    expect(decodeEntities("&notarealentity; &#xzzzz; &#9999999999999;")).toBe("&notarealentity; &#xzzzz; &#9999999999999;");
  });
});

describe("fragments", () => {
  it("splits and decodes the fragment", () => {
    expect(stripFragment("https://a.test/page/#seccion-uno")).toBe("https://a.test/page/");
    expect(fragmentOf("https://a.test/page/#seccion-uno")).toBe("seccion-uno");
    expect(fragmentOf("https://a.test/page/")).toBeNull();
  });
});

describe("resolveHref", () => {
  it("resolves relative references against the page", () => {
    expect(resolveHref("/uploads/a.pdf", "https://a.test/deep/page/")).toBe("https://a.test/uploads/a.pdf");
  });

  it("ignores fragments and script schemes", () => {
    expect(resolveHref("#seccion", "https://a.test/")).toBeNull();
    expect(resolveHref("javascript:void(0)", "https://a.test/")).toBeNull();
  });
});

describe("bot walls and journal downloads", () => {
  it("recognises an F5 access policy challenge", () => {
    expect(isBotWall("<html><body>support ID is BOT-CGT-16452133683564771095</body></html>")).toBe(true);
    expect(isBotWall("<html><title>Please enable JavaScript to view the page content</title></html>")).toBe(true);
  });

  it("does not mistake a normal page for a challenge", () => {
    expect(isBotWall("<html><head><title>Estadísticas</title></head><body>Contenido</body></html>")).toBe(false);
  });

  it("spots an Open Journal Systems download URL and adds the download flag", () => {
    expect(isOjsDownloadUrl("https://revistas.test/index.php/rev/article/download/15053/22220")).toBe(true);
    expect(isOjsDownloadUrl("https://revistas.test/index.php/rev/article/download/15053/22220?download=1")).toBe(false);
    expect(isOjsDownloadUrl("https://revistas.test/index.php/rev/article/view/15053")).toBe(false);
    expect(withOjsDownload("https://revistas.test/index.php/rev/article/download/15053/22220")).toBe(
      "https://revistas.test/index.php/rev/article/download/15053/22220?download=1",
    );
  });

  it("recognises HTML bodies", () => {
    expect(looksLikeHtml("  <!DOCTYPE html><html></html>")).toBe(true);
    expect(looksLikeHtml("%PDF-1.4\nwhatever")).toBe(false);
  });
});

describe("isChromeAsset", () => {
  it("rejects theme files, logos and icons", () => {
    expect(isChromeAsset("https://a.test/wp-content/themes/misma/logo.png")).toBe(true);
    expect(isChromeAsset("https://a.test/wp-includes/images/media-default.png")).toBe(true);
    expect(isChromeAsset("https://a.test/img/favicon.ico")).toBe(true);
    expect(isChromeAsset("https://a.test/static/sprite.svg")).toBe(true);
  });

  it("keeps content uploaded by the site", () => {
    expect(isChromeAsset("https://a.test/wp-content/uploads/2022/09/grafico_EE.jpg")).toBe(false);
  });
});

describe("minePage", () => {
  const base = "https://siesue.test/estadisticas/";

  it("collects documents, Tableau renders and figures from one page", () => {
    const html = `
      <html><head><title>Estadísticas</title></head><body>
        <a href="/docs/informe.pdf">Informe</a>
        <img src="https://public.tableau.com/static/images/ma/matricula_final/presentacion/1_rss.png" alt="Matrícula">
        <img src="/wp-content/uploads/2022/09/grafico_EE.jpg" alt="Gráfico">
      </body></html>`;
    const assets = minePage(html, base);
    expect(assets.title).toBe("Estadísticas");
    expect(assets.pdfs).toEqual(["https://siesue.test/docs/informe.pdf"]);
    expect(assets.tableau).toEqual(["https://public.tableau.com/static/images/ma/matricula_final/presentacion/1_rss.png"]);
    expect(assets.images).toEqual(["https://siesue.test/wp-content/uploads/2022/09/grafico_EE.jpg"]);
  });

  it("picks up an Open Journal Systems download, which has no file extension", () => {
    const assets = minePage(`<html><head><title>T</title></head><body><a href="/index.php/rev/article/download/15053/22220">PDF</a></body></html>`, base);
    expect(assets.pdfs).toEqual(["https://siesue.test/index.php/rev/article/download/15053/22220"]);
  });

  it("decodes slash-encoded URLs, including ones inside scripts", () => {
    const html = `<html><head><title>T</title></head><body>
      <meta name="og:image" content="https:&#047;&#047;public.tableau.com&#047;static&#047;images&#047;Dw&#047;dash&#047;Tableros&#047;1_rss.png">
      <script>var json_viz = '{"img_url":"https://public.tableau.com/static/images/Dw/dash/Tableros/1_rss.png"}';</script>
    </body></html>`;
    const assets = minePage(html, base);
    expect(assets.tableau).toEqual(["https://public.tableau.com/static/images/Dw/dash/Tableros/1_rss.png"]);
  });

  it("drops site chrome and keeps the page text for title matching", () => {
    const html = `<html><head><title>Diplomas 2021-2024</title></head><body>
      <img src="/wp-content/themes/misma/logo.png">
      <img src="/wp-content/uploads/2021/06/diplomas.png" alt="Diplomas de las universidades estatales">
    </body></html>`;
    const assets = minePage(html, base);
    expect(assets.images).toEqual(["https://siesue.test/wp-content/uploads/2021/06/diplomas.png"]);
    expect(assets.text).toContain("Diplomas de las universidades estatales");
  });
});

describe("searchTerms", () => {
  it("keeps the distinctive words from the deposited file name and the title", () => {
    expect(searchTerms(["OPES_15_2026_Enlace_contenido_estadistica_diplomas_2021-2025.pdf", "Estadísticas de diplomas otorgados"])).toEqual([
      "estadisticas",
      "estadistica",
      "otorgados",
      "diplomas",
    ]);
  });

  it("drops years, short words and generic file-name labels", () => {
    expect(searchTerms(["título de la tesis 2021-2025"])).toEqual(["tesis"]);
  });
});
