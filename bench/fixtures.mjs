import { makeRecord } from "../dist/oai.js";

const WORDS = [
  "costa", "rica", "educacion", "biologia", "bosque", "nublado", "agua", "suelo", "salud", "turismo",
  "musica", "historia", "derecho", "economia", "quimica", "fisica", "ambiente", "pacifico", "caribe", "gestion",
  "tecnologia", "software", "docentes", "estudiantes", "comunidad", "sostenible", "politica", "cultura", "lengua", "archivo",
  "acta", "independencia", "tesis", "estudio", "analisis", "modelo", "sistema", "desarrollo", "regional", "urbano",
  "rural", "migracion", "energia", "clima", "flora", "fauna", "mercado", "empleo", "vivienda", "transporte",
];

// Deterministic linear congruential generator, so every run sees the same data.
function lcg(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function pick(rand, n) {
  return Array.from({ length: n }, () => WORDS[Math.floor(rand() * WORDS.length)]).join(" ");
}

export function syntheticRecords(count, repo = "CONARE", seed = 42) {
  const rand = lcg(seed);
  const records = [];
  for (let i = 0; i < count; i++) {
    records.push(makeRecord({
      repo,
      oai_id: `oai:bench:${i}`,
      handle: `1234/${i}`,
      title: pick(rand, 6),
      creators: [`Apellido${i % 97}, Nombre${i % 53}`],
      date: String(1990 + (i % 35)),
      year: 1990 + (i % 35),
      abstract: pick(rand, 30),
      subjects: [WORDS[i % WORDS.length]],
      rights: null,
      language: "es",
      urls: [],
      host: null,
    }));
  }
  return records;
}

export function oaiPage(count, { offset = 0, token = null } = {}) {
  const records = Array.from({ length: count }, (_, i) => {
    const n = offset + i;
    return `<record>
  <header><identifier>oai:bench:${n}</identifier></header>
  <metadata>
    <oai_dc:dc xmlns:oai_dc="http://www.openarchives.org/OAI/2.0/oai_dc/" xmlns:dc="http://purl.org/dc/elements/1.1/">
      <dc:title>Estudio ${n} sobre bosque nublado en Costa Rica</dc:title>
      <dc:creator>Apellido${n % 97}, Nombre${n % 53}</dc:creator>
      <dc:date>${1990 + (n % 35)}</dc:date>
      <dc:identifier>https://hdl.handle.net/1234/${n}</dc:identifier>
      <dc:description>Resumen del estudio ${n} con descripción de la metodología usada en el análisis.</dc:description>
      <dc:subject>${WORDS[n % WORDS.length]}</dc:subject>
    </oai_dc:dc>
  </metadata>
</record>`;
  }).join("\n");
  const tokenXml = token ? `<resumptionToken completeListSize="0" cursor="0">${token}</resumptionToken>` : `<resumptionToken completeListSize="${count}" cursor="0"/>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<OAI-PMH xmlns="http://www.openarchives.org/OAI/2.0/">
  <ListRecords>
${records}
    ${tokenXml}
  </ListRecords>
</OAI-PMH>`;
}

export function dspacePage(page, totalPages, count = 100) {
  const objects = Array.from({ length: count }, (_, i) => {
    const n = page * count + i;
    return {
      _embedded: {
        indexableObject: {
          uuid: `uuid-${n}`,
          handle: `20.500.14951/${n}`,
          name: `Registro ${n}`,
          metadata: {
            "dc.title": [{ value: `Estudio ${n} sobre bosque nublado en Costa Rica` }],
            "dc.contributor.author": [{ value: `Apellido${n % 97}, Nombre${n % 53}` }],
            "dc.date.issued": [{ value: String(1990 + (n % 35)) }],
            "dc.description.abstract": [{ value: `Resumen del estudio ${n} con descripción de la metodología.` }],
            "dc.subject": [{ value: WORDS[n % WORDS.length] }],
          },
        },
      },
    };
  });
  return JSON.stringify({
    _embedded: { searchResult: { _embedded: { objects }, page: { number: page, size: count, totalPages, totalElements: totalPages * count } } },
  });
}
