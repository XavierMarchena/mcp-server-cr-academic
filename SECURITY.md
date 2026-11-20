# Política de seguridad

## Versiones soportadas

Solo la última versión publicada en npm recibe correcciones de seguridad.

## Cómo reportar una vulnerabilidad

No abras un issue público. Usa el [reporte privado de vulnerabilidades de GitHub](https://github.com/XavierMarchena/mcp-server-cr-academic/security/advisories/new) con:

- la versión afectada y tu entorno (sistema operativo, versión de Node);
- los pasos para reproducirla y, si es posible, una prueba mínima;
- el impacto que consideras.

Responderemos en un plazo de 5 días hábiles con una evaluación inicial y, si el reporte es válido, con un plan de corrección.

## Alcance

Está en alcance:

- acceso a direcciones internas o de metadatos desde el servidor (SSRF);
- escritura de archivos fuera de la carpeta de descargas;
- inyección de contenido en citas o en la salida de las herramientas;
- consumo excesivo de memoria o de disco provocado por respuestas remotas.

Fuera de alcance: fallos de los repositorios institucionales o de sitios de terceros que el servidor consulta.

## Diseño de seguridad

- Toda petición saliente pasa por `safeFetch` (`src/netguard.ts`): solo `http(s)`, sin credenciales en la URL, sin direcciones privadas, de loopback, link-local ni de metadatos, y cada redirección se valida de nuevo.
- Las respuestas de APIs y de páginas tienen un tope de tamaño.
- Los campos de texto que llegan de repositorios se truncan y se limpian antes de devolverlos.
- El servidor no ejecuta contenido remoto. El navegador headless es opcional y está desactivado por defecto.
