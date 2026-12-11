# React + Vite

This template provides a minimal setup to get React working in Vite with HMR and some ESLint rules.

Currently, two official plugins are available:

- [@vitejs/plugin-react](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react) uses [Oxc](https://oxc.rs)
- [@vitejs/plugin-react-swc](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react-swc) uses [SWC](https://swc.rs/)

## React Compiler

The React Compiler is not enabled on this template because of its impact on dev & build performances. To add it, see [this documentation](https://react.dev/learn/react-compiler/installation).

## Expanding the ESLint configuration

If you are developing a production application, we recommend using TypeScript with type-aware lint rules enabled. Check out the [TS template](https://github.com/vitejs/vite/tree/main/packages/create-vite/template-react-ts) for information on how to integrate TypeScript and [`typescript-eslint`](https://typescript-eslint.io) in your project.


## Contexto de conversaciones (LAB-WEB-03)

El backend captura el origen canónico del montaje activo y la identidad del
directorio (ruta, dispositivo e inode). El identificador público es un SHA-256;
el nombre visible es solo el nombre del proyecto, no la ruta del host. Dos
proyectos con el mismo nombre no comparten identidad. Una sustitución o traslado
del directorio requiere una conversación nueva; no se reconstruye su asociación.

Se añade, al inicializar el backend, la tabla `conversation_projects`, sin alterar
filas históricas ni el esquema de `conversaciones`/`mensajes`. No se ha ejecutado
esta inicialización sobre datos productivos. El campo HTTP `projectContext` es
aditivo: `state`, `id`, `name`, `activeId`, `activeName`, `canContinue`. El campo
legacy `workspace` de conversaciones se presenta como `/workspace`; no es una
autoridad ni expone rutas históricas del host. El valor enviado por el cliente
no decide la asociación. Los endpoints de administración de workspaces conservan
sus contratos existentes.

Estados: `known` (mismo proyecto verificado), `different`, `unavailable` (retirado
del catálogo autorizado, eliminado o sustituido), `legacy` y `unknown`. Los cuatro
últimos permiten consulta, con advertencia, pero no nuevos mensajes ni respuestas.
La UI combina la advertencia con la protección de borradores en un solo diálogo.
La apertura nunca activa un proyecto. La selección y activación siguen siendo
acciones explícitas del usuario. El backend revalida el contexto en cada POST de
mensajes/respuesta y antes de planificar lectura de archivos.

Frontend y backend deben actualizarse conjuntamente. Un backend antiguo sin el
campo adicional deja el chat nuevo en modo conservador de solo consulta. Las
rutas privadas conservan la autenticación/CSRF existentes. La tabla adicional se
conserva si se retira el código; no se prescribe borrarla ni reescribir historial.
La observación del montaje no impide cambios externos concurrentes por Docker o
por otros operadores: esta fase no acredita exclusividad operativa ni modifica
las decisiones de Meta A, que continúa pospuesta y en NO-GO productivo.


La inicialización comprueba las columnas, la clave primaria y la referencia con
borrado en cascada de `conversation_projects`. Un esquema incompatible se rechaza
sin reparación automática. La primera ejecución nueva sí crea una tabla
persistente cuando falta. Se probaron inicialización repetida, reapertura en
SQLite temporal, fallo de escritura e interrupción de transacciones; esto no
constituye una migración ni un rollback ejecutados sobre producción. Antes de
cualquier actualización se requiere un respaldo consistente y verificable de
SQLite y del código anterior, con autorización separada. Retirar el código no
borra la tabla adicional ni recupera mensajes posteriores desde un respaldo viejo.


## Tareas supervisadas (LAB-AUTO-01, candidato no desplegado)

La sección Tareas utiliza planes explícitos de 1 a 8 pasos. No planifica con IA.
El servidor captura el proyecto activo mediante el verificador de LAB-WEB-03;
un identificador aportado por el cliente no puede elegir otro proyecto.

Acciones cerradas implementadas:

- `verify_context`: verificar nuevamente el contexto autorizado del proyecto.
- `measure_text`: contar unidades UTF-16 y líneas de un texto suministrado,
  comprobando un mínimo explícito. El resultado no reproduce el texto.
- `review_plan`: contar pasos del plan y pasos anteriores realmente completados.

Son operaciones reales y puras sobre datos en memoria; no leen ni escriben
archivos del proyecto, no ejecutan shell, Git, OpenCode, Ollama ni inferencia.
Las pruebas sustituyen exclusivamente el proveedor de contexto y las sesiones;
no demuestran ejecución remota ni tareas de programación autónomas.

Cada paso requiere una aprobación nueva desde Tareas o desde Acciones, mediante
el endpoint privado existente `/api/actions/decision`. La aprobación expira a los
5 minutos y vincula tarea, paso, acción, proyecto y versión. No se reaprovecha al
pausar, cancelar, denegar, expirar o reintentar. Se conserva la misma autoridad de
operador emparejado de Acciones: no existe aislamiento entre usuarios ni ACL por
tarea. No se amplían permisos. No introducir datos privados en planes de prueba.

Las rutas aditivas privadas son GET/POST `/api/tasks`, GET `/api/tasks/:id` y
POST `/api/tasks/:id/control`. Sus controles son `request_step`, `pause`, `resume`,
`cancel` y `retry`, con versión obligatoria. Se conservan sesión, origen, Host,
CSRF, límites de body y revalidación tras operaciones asíncronas. No hay API para
imponer estados, ejecutar comandos o seleccionar rutas arbitrarias.

Ciclo: lista → esperando aprobación → ejecutando → lista/finalizada. Denegar o
expirar pausa; fallar registra un error sanitizado. Reanudar no ejecuta nada;
reintentar un paso puro fallido exige otra aprobación (máximo 3 intentos).
Pausar/cancelar durante una comprobación pendiente impide publicar un resultado
obsoleto y espera su resolución; no promete interrumpir procesos externos.
No hay pasos externos ni operaciones diferidas en esta versión.

El registro es **volátil**: tareas, entradas, resultados, aprobaciones e historial
solo existen en memoria del backend. Reiniciarlo pierde todo y nunca reanuda
trabajos. No se crea esquema SQLite ni migración. Límites: 32 tareas por instancia,
512 recibos y unas 120 transiciones por tarea; al agotarlos se rechaza nueva
actividad. No hay borrado automático ni recuperación persistente. No se deben
incorporar efectos externos mientras se dependa de esta recuperación volátil.
Logout desmonta la vista y elimina sus campos de memoria del navegador; no elimina
las tareas compartidas del backend ni constituye una orden de cancelación global.
Una sesión revocada no puede autorizar ni completar un paso pendiente.

La observación es manual, sin polling ni trabajos en background. La interfaz
muestra pasos comprobados y resultados, sin porcentajes estimados. Frontend y
backend se deben revisar conjuntamente; esto no autoriza iniciar servicios ni
desplegar. La primera capacidad pendiente para programación real es un adaptador
acotado de lectura, ligado al workspace y a las aprobaciones existentes, con
pruebas de identidad y límites de acceso. Escritura, shell y ejecución remota
continúan deshabilitadas. Meta A permanece pospuesta y en NO-GO productivo.
