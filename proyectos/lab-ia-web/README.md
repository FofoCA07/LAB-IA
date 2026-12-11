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


## Tareas supervisadas (LAB-AUTO-01 y LAB-AUTO-02, no desplegadas)

La sección Tareas utiliza planes explícitos de 1 a 8 pasos. No planifica con IA.
El servidor captura el proyecto activo mediante el verificador de LAB-WEB-03;
un identificador aportado por el cliente no puede elegir otro proyecto.

Acciones cerradas implementadas:

- `verify_context`: verificar nuevamente el contexto autorizado del proyecto.
- `measure_text`: contar unidades UTF-16 y líneas de un texto suministrado,
  comprobando un mínimo explícito. El resultado no reproduce el texto.
- `review_plan`: contar pasos del plan y pasos anteriores realmente completados.

Las tres acciones originales son puras. LAB-AUTO-02 añade lectura controlada y
consulta de su resultado; no se escribe contenido del proyecto ni se ejecutan
shell, OpenCode, Ollama o inferencia. Git se consulta solo con argumentos fijos
de lectura de metadata. Las pruebas usan archivos reales en fixtures temporales
y sustituyen el catálogo Git y el proveedor de contexto, sin crear commits.
No demuestran ejecución remota ni programación autónoma.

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
reintentar un paso fallido exige otra aprobación (máximo 3 intentos).
Pausar/cancelar durante una comprobación pendiente impide publicar un resultado
obsoleto y espera su resolución; no promete interrumpir procesos externos.
No hay ejecución remota ni operaciones diferidas en esta versión.

El registro es **volátil**: tareas, entradas, resultados, aprobaciones e historial
solo existen en memoria del backend. Reiniciarlo pierde todo y nunca reanuda
trabajos. No se crea esquema SQLite ni migración. Límites: 32 tareas por instancia,
512 recibos y unas 120 transiciones por tarea; al agotarlos se rechaza nueva
actividad. No hay borrado automático ni recuperación persistente. No se deben
incorporar efectos persistentes sobre proyectos mientras se dependa de esta recuperación volátil.
Logout desmonta la vista y elimina sus campos de memoria del navegador; no elimina
las tareas compartidas del backend ni constituye una orden de cancelación global.
Una sesión revocada no puede autorizar ni completar un paso pendiente.
Los contenidos de lectura permanecen en memoria como parte del registro compartido
de tareas hasta terminar la instancia; logout no purga ese registro del backend.

La observación es manual, sin polling ni trabajos en background. La interfaz
muestra pasos comprobados y resultados, sin porcentajes estimados. Frontend y
backend se deben revisar conjuntamente; esto no autoriza iniciar servicios ni
desplegar. El adaptador de lectura se incorpora en LAB-AUTO-02, sin activar escritura, shell
ni ejecución remota. No se han añadido agentes autónomos ni persistencia nueva. Meta A permanece pospuesta y en NO-GO productivo.


## Lectura de tareas (LAB-AUTO-02)

`read_file` recibe exclusivamente `{path}` relativo al proyecto; no recibe rutas
absolutas, workspace del cliente ni comandos. `inspect_read_result` recibe
`{sourceStep}` (posición empezando en 1), necesariamente un `read_file` anterior
de la misma tarea. Cada paso exige otra aprobación, incluso la consulta de un
resultado ya leído. No hay referencias entre tareas ni búsqueda libre de archivos. Los eventos de
aprobación, ejecución y error llevan stepId y se muestran con el número de paso.

Política inicial: un archivo rastreado por Git, en etapa 0, modo regular. Rutas
ASCII de hasta 240 caracteres, componentes de hasta 80, sin traversal, vacíos,
barras invertidas, escapes URL o nombres ocultos. Extensiones permitidas: txt, md,
js, jsx, mjs, cjs, ts, tsx, css, html, py, cs, java, go, rs, c, h y cpp. Se rechazan
rutas de secretos/credenciales/tokens/keys, config, auth, cachés, dependencias,
logs, builds y respaldos; la lista exacta está en `shared/task-file-contract.js`.
No se admiten JSON/YAML, binarios, dispositivos, FIFO ni enlaces duros múltiples.
Todos los symlinks se rechazan, incluso si apuntan dentro del proyecto.

La preparación verifica únicamente metadata, sin leer contenido. La aprobación
se liga a tarea/paso/acción/ruta/proyecto/versión/expiración y a una identidad
privada de archivo (inode, dispositivo, modo, enlaces, tamaño y tiempos).
Si cambia el archivo después de preparar la aprobación, falla; un reintento
explícito requiere otra aprobación que capture su estado nuevo.

Se reutiliza el opener por descriptores del lector de propuestas, con opción
interna `pinOnly` Linux O_PATH: comprobar que sea regular no abre un dispositivo
para E/S. La lectura posterior sigue solo ese descriptor propio. El recorrido
por componentes usa O_NOFOLLOW y un descriptor raíz verificado contra la
identidad LAB-WEB-03, no un prefijo de texto. Se comprueban nuevamente archivo,
root, catálogo y proyecto antes de publicar. Si Linux/procfs/apertura segura no
están disponibles, se rechaza; no hay fallback a una apertura insegura.
Se comparten locks con propuestas y activación del backend.

Máximo de archivo: 64 KiB. Se valida texto UTF-8 estricto y controles; se devuelve
un máximo de 8 KiB de prefijo, sin cortar caracteres. Se distinguen `complete` y
`truncated`, con bytes de origen/devueltos. Archivos mayores de 64 KiB se rechazan.
El paso posterior procesa solo ese prefijo retenido, preserva la indicación de
truncamiento y devuelve cuentas, sin duplicar contenido ni volver al filesystem.
Con 32 tareas y 8 pasos el contenido retenido queda acotado a 2 MiB (más metadata,
escapado JSON y estructuras de memoria). No hay persistencia ni purga por logout.

Errores: archivo rechazado, no disponible, cambiado, demasiado grande, binario,
posible contenido sensible, temporal o entorno no soportado. No se exponen
mensajes de sistema, rutas absolutas ni el contenido rechazado en logs/errores.
La interfaz presenta texto escapado, no HTML ejecutable. Un detector conservador
rechaza patrones de claves/credenciales evidentes; no es una garantía DLP. El
operador debe aprobar solo código/documentación que esté autorizado a consultar:
un archivo con nombre inocuo también podría contener información confidencial.

Se revalidan sesión, cancelación y plazo entre operaciones/chunks. El límite de
observación es 10 s, comprobado en checkpoints; no se promete abortar de inmediato
una llamada al kernel bloqueada. La tarea conserva sus recursos hasta resolver
la operación y descarta contenido si pierde autorización o contexto. No hay un
trabajo remoto ni proceso externo que cancelar. Solo hay reintentos explícitos
con nueva autorización (máximo 3 intentos).

Los locks coordinan el backend, no a otros programas. No se afirma impedir toda
modificación externa, montaje o ataque de un administrador privilegiado al
filesystem; la lectura puede actualizar atime según su configuración. Se detectan
sustituciones y cambios observados; ante incertidumbre no se publica resultado.

Para despliegue futuro se deben actualizar juntos frontend, backend y shared;
verificar el opener en el filesystem de destino, permisos de lectura y Git de
metadata sin hooks/fsmonitor. No desplegar con frontend antiguo que desconoce
las nuevas acciones. Esta fase no inicia index.js, no ejecuta migración ni accede
a SQLite productivo. La inicialización previa de LAB-WEB-03 y sus respaldos siguen
requiriendo un plan/autorización separados. Retirar código no revierte datos de
SQLite ni recupera tareas volátiles; no borrar tablas ni HOME como rollback.
La aceptación usa datos sintéticos y no autoriza despliegue. Meta A sigue pospuesta.

### LAB-AUTO-03: propuestas revisables, sin aplicación

Un plan explícito puede incluir `prepare_proposal` después de `read_file`.
Sus únicos parámetros son `sourceStep` (lectura anterior de la misma tarea) y
`proposedContent` (contenido completo explícito, no generado por IA). La UI
permite seleccionar esa lectura al preparar el plan, revisar la entrada y,
tras las aprobaciones independientes, consultar original, propuesta y diff.
Después de una lectura completa también permite introducir o ajustar el texto
mediante `set_proposal` con tarea/paso/versión exactos. Solo modifica la entrada
en memoria mientras está pendiente, sin aprobación en curso; revalida proyecto
y sesión y aumenta la versión antes de solicitar una autorización nueva.
El contenido vacío propone vaciar el contenido; no elimina el archivo. Un
contenido idéntico genera una propuesta sin cambios. Se puede rechazar el
resultado sin borrar su evidencia; si otro paso esperaba aprobación, se invalida
esa autorización y vuelve a solicitarse con la versión nueva. No existe botón ni autorización de aplicar.

La lectura conserva evidencia privada en memoria asociada al resultado real:
identidad de archivo, versión de metadata y SHA-256. Copiar o fabricar un DTO
no proporciona esa evidencia. La preparación revalida permisos de lectura,
catálogo Git, contexto e identidad, vuelve a leer y compara el hash antes y
después de generar el diff. No utiliza rutas aportadas por el cliente para
seleccionar otro archivo. Una lectura truncada se rechaza para diff completo;
un snapshot modificado o incompatible exige volver a leer mediante otra tarea,
no actualizar silenciosamente el original. Los errores no incluyen rutas del
host ni mensajes internos.

Se reutiliza `generateDeterministicDiff`, también usado por change proposals:
helper existente con ejecutables y argumentos fijos, pipes anónimos y
`shell:false`; Git `diff --no-index` sin hooks, textconv ni diff externo.
No recibe comandos del usuario y no escribe archivos ni índice. No se reutiliza
el registro de propuestas aplicables porque dispone de `claim/apply`. Estas
propuestas internas tienen `applicable:false` y no se registran en ese almacén.
Preparar el diff no concede permisos para aplicar; usar su ID en la ruta de
aplicación existente no encuentra una propuesta registrada.

Cada propuesta vincula tarea, paso, lectura fuente, proyecto, archivo relativo,
hash, identidad opaca, versión de ejecución y fecha. La aprobación existente de
Acciones se liga también a los parámetros exactos, versión y expiración e indica
archivo y hash del contenido propuesto. Sesión/CSRF/origen y contexto se
revalidan; pausa, cancelación o expiración durante la operación impiden publicar.
Los reintentos necesitan autorización nueva y no duplican resultados completados.

Límites: original completo y propuesta de hasta 8 KiB UTF-8 cada uno; diff de
hasta 32 KiB; hasta dos pasos de propuesta por tarea; ocho pasos y 32 tareas por
instancia por defecto. El cuerpo HTTP conserva su límite conjunto de 24 KiB,
incluido el escapado JSON: un plan que lo exceda se rechaza aunque sus campos
individuales sean válidos. Presupuesto de generación/revalidación de 3 s,
comprobado en checkpoints; no garantiza interrupción inmediata del kernel.
El helper existente limita a 128 KiB su salida antes del límite adicional del
adaptador. Entradas, resultados y eventos quedan acotados; no hay un historial
ilimitado ni persistencia nueva. Rechazar conserva el snapshot para revisión.

La UI renderiza texto escapado y permite recorrer los bloques con teclado.
`verified_at_creation` significa verificado al crear, no vigencia perpetua.
Los locks no impiden escrituras externas tras la comprobación; esta fase no
ofrece una autorización de aplicación futura. No se garantiza detectar todo
secreto en texto ni se debe introducir contenido privado innecesario. Tareas,
lecturas y propuestas siguen siendo volátiles y compartidas por los operadores
autenticados conforme al modelo existente; logout no purga el almacén global.

Despliegue futuro separado: actualizar juntos frontend, módulos de tareas,
lector y contratos shared; conservar el helper y sus prerrequisitos Linux/Git/
Python ya existentes. LAB-AUTO-03 no añade tablas ni migraciones; la inicialización
pendiente de LAB-WEB-03 conserva sus riesgos y requiere respaldo y autorización
propios. No iniciar producción para validar esta fase. La aceptación aislada
no autoriza despliegue, ejecución de contenido ni aplicación de propuestas.
Meta A continúa pospuesta y NO-GO productivo.

### LAB-AUTO-04: validación en copia temporal

`validate_proposal` recibe solo `{proposalStep}`: un paso anterior de
`prepare_proposal` de la misma tarea. No admite rutas, comandos, contenidos nuevos
ni IDs arbitrarios. Un plan puede validar como máximo dos propuestas diferentes,
una vez cada una; un fallo admite los reintentos explícitos existentes, con otra
aprobación y un directorio nuevo. No vuelve a ejecutar un paso completado.

Leer, preparar el diff y validar la copia requieren tres aprobaciones distintas.
La autorización de copia vincula tarea/paso/proyecto/versión y propuesta/versión,
archivo y hashes original/propuesto. No autoriza aplicar al proyecto original.
Se conservan los guards de sesión, origen y CSRF, el plazo de aprobación y las
revalidaciones de contexto. Rechazar la propuesta invalida su permiso pendiente;
pausar/cancelar durante la operación impide publicar y ejecuta la limpieza.

El validador reutiliza la evidencia privada de lectura: confirma identidad y
SHA-256 del original antes de crear la copia, después de escribirla y después de
limpiarla. No usa un DTO del cliente como prueba de lectura. Rechaza snapshots
obsoletos, permisos/contexto incompatibles y propuestas rechazadas. Conserva la
política de LAB-AUTO-02: rutas relativas autorizadas, sin traversal, symlinks,
hardlinks inesperados, dispositivos ni archivos especiales.

Solo Linux con procfs y apertura segura. Se crea un directorio exclusivo bajo
`/tmp` con modo 0700 y un archivo nuevo de modo 0600. La copia tiene un nombre
interno fijo; la ruta relativa del proyecto es metadata, nunca destino de
escritura. No se copian el workspace completo, `.git`, dependencias ni secretos.
No se crean hardlinks/symlinks. El directorio permanece anclado a un descriptor;
la creación usa O_EXCL/O_NOFOLLOW. Se comprueban identidad, propietario, permisos,
número de enlaces, tamaño y la ausencia de archivos adicionales.

Primero se escriben y verifican los bytes originales en la copia. Después se
reemplazan únicamente sus bytes por el contenido propuesto y se verifica el
resultado exacto y su hash. Se regenera el diff con el generador determinista ya
existente y se compara con la propuesta; no se llama al aplicador productivo ni
se utiliza shell para escribir. El helper de diff usa sus ejecutables fijos,
sin shell, sin scripts del workspace y sin ejecución del contenido propuesto.

Límites: un archivo de hasta 8 KiB por validación, dos copias simultáneas por
almacén de tareas y dos pasos de validación por tarea. No se retiene contenido
adicional de la copia en los resultados. Se conservan los límites de tareas,
recibos, intentos, body e historial existentes. Presupuesto total de 10 s mediante
checkpoints; no garantiza interrumpir instantáneamente una operación del kernel.

El resultado identifica tarea, paso, propuesta y versión, proyecto, archivo,
hash original y temporal, bytes, un archivo afectado, diff comprobado, fecha y
limpieza confirmada. La UI presenta hashes resumidos, estados y errores
sanitizados; el contenido sigue renderizándose como texto. Un paso pendiente es
NO VERIFICADO; un fallo no publica un resultado exitoso. No se revelan las rutas
internas del temporal ni mensajes de sistema.

**Validado en copia temporal no significa probado funcionalmente.** No compila,
no ejecuta pruebas, no ejecuta el código y no demuestra corrección del programa.
No existe botón Aplicar ni autorización de escritura sobre el proyecto original.
La evidencia es válida en el momento de observación, no garantiza que el original
permanezca inmutable después frente a otros escritores.

La copia se elimina antes de publicar éxito, también ante fallos, pausa o
cancelación. La limpieza cierra descriptores y elimina solo el archivo conocido y
su directorio verificado; no usa limpieza recursiva global. Si no puede acreditar
la identidad o la limpieza, falla con `COPY_CLEANUP` y exige revisión operativa,
sin borrar recursos desconocidos ni declarar éxito. Este fallo se conserva aun
si coincidió con pausa/cancelación; no admite reintento y bloquea nuevas
validaciones en la instancia hasta revisión operativa. Reiniciar no acredita
que un residuo haya sido conciliado. Una caída abrupta del proceso
podría dejar un temporal privado: no hay recolector automático ni recuperación
persistente. Los permisos no aíslan procesos del mismo UID ni un administrador
privilegiado. No se afirma impedir modificaciones externas del filesystem.

Despliegue futuro separado: actualizar conjuntamente frontend, task-store,
validador y contrato shared, verificar Linux/procfs, permisos y espacio de `/tmp`,
política de temporales y recuperación ante caída. No hay migraciones nuevas ni
persistencia de tareas; siguen pendientes las condiciones de despliegue de
LAB-WEB-03. No iniciar producción ni aplicar al original para probar esta fase.
La capacidad siguiente sería una comprobación estática acotada y expresamente
autorizada sobre la copia, sin ejecutar scripts ni código del proyecto.
Meta A sigue pospuesta y NO-GO productivo.

### LAB-AUTO-05: análisis sintáctico estático

`analyze_syntax` recibe solo `{validationStep, language}`. La fuente debe ser un
paso anterior y completado de `validate_proposal` de la misma tarea. No admite
contenido, rutas, opciones del parser ni IDs de propuestas aportados por el
cliente. Se vincula al ID/versión de esa validación, propuesta/versión, proyecto,
archivo, hash propuesto y versión de ejecución de la tarea. Un plan permite
hasta dos análisis, uno por validación fuente, dentro de los ocho pasos actuales.

Leer, preparar propuesta, validar y analizar son cuatro permisos independientes.
El permiso de análisis conserva sesión/CSRF/origen, expiración y comprobaciones
de contexto, versión y cancelación. No permite aplicar cambios ni ejecutar código.
Una propuesta rechazada invalida el permiso pendiente. Un resultado viejo de
validación no evita la revalidación actual de identidad, permisos y SHA-256 del
original; si cambió, se rechaza sin analizar.

El temporal de LAB-AUTO-04 ya fue eliminado. El análisis crea otro directorio
privado nuevo y reproduce/verifica de nuevo el único archivo autorizado. El
validador entrega al analizador únicamente el texto leído de esa copia verificada,
no una ruta ni un descriptor. Tras el análisis se comprueban nuevamente la copia,
el original, la autorización y la limpieza. No se prolonga la copia anterior,
no se reutilizan directorios ni se publica una ruta de acceso a temporales.
Los límites, permisos y bloqueo por limpieza incierta de LAB-AUTO-04 se mantienen.

Analizador habilitado: **Espree**, ya instalado como dependencia transitiva de
ESLint (versión observada 11.2.0; cada resultado registra la versión real).
Opciones fijas: ECMAScript 2024, módulo para `.js`/`.mjs`/`.jsx`; script con retorno
global para `.cjs`. JSX requiere seleccionar `jsx` y un archivo `.jsx`; usa el
soporte integrado de Espree/acorn-jsx. La extensión solo selecciona el dialecto
compatible: el parser todavía debe analizar el contenido. No resuelve imports,
no carga módulos mencionados en el texto y no lee configuración del workspace.
No hay plugins, macros ni transformaciones configurables por el proyecto.

TypeScript, Python, Java, texto y combinaciones lenguaje/extensión incompatibles
son **UNSUPPORTED** en esta acción. Se observó también Babel parser instalado con
soporte tipado para JSX/TypeScript, pero no se habilita un segundo adaptador ni
se atribuye a Espree soporte TypeScript. No se instalaron dependencias. Antes de
cualquier despliegue se debe acreditar disponibilidad de Espree y Node compatible;
una instalación que omita dependencias de desarrollo podría no incluir Espree.
Su ausencia se registra como ERROR y no inicia instalaciones automáticas.

El parser síncrono se ejecuta en un worker con entrada de hasta 8 KiB, argumentos
Node vacíos y entorno vacío. No se heredan preloads/configuraciones del proceso
para el worker. Presupuesto de 2 s, incluyendo carga del parser; heap viejo de
32 MiB, joven de 8 MiB y stack de 2 MiB. El límite existente de dos copias limita
también a dos workers simultáneos desde Tareas. La salida estándar/error se
consume sin registrar contenido y se limita a 4 KiB.

Al vencer el plazo o invalidarse la autorización, se solicita terminación real
del worker y se espera su evento de salida antes de resolver y limpiar. No se
presenta un simple checkpoint como interrupción del parser. La cancelación se
consulta cada 25 ms en el hilo principal sin sondear el workspace continuamente;
el contexto completo se revalida en los checkpoints del validador. Los límites
V8 acotan su heap/stack, no son un límite exacto de RSS ni aislamiento de procesos
del mismo UID. La planificación del SO y llamadas al kernel no son tiempo real;
no se promete cancelación instantánea. No es un sandbox para ejecutar código:
el contenido solo se pasa como dato a `espree.parse`.

Resultados explícitos:

- `VALID`: el parser compatible aceptó el dialecto configurado; cero diagnósticos.
- `INVALID`: el parser encontró un error de sintaxis; se muestra el primero.
- `UNSUPPORTED`: no se ejecutó un parser compatible; no equivale a PASS.
- `ERROR`: fallo interno, carga, protocolo, recursos o tiempo; no equivale a VALID.

Los tres últimos estados dejan el paso/tarea fallidos y conservan el resultado
para consultar. Solo ERROR admite reintento explícito con permiso y copia nuevos,
hasta el máximo existente de tres intentos. INVALID y UNSUPPORTED requieren otro
plan/contenido adecuado, no una repetición automática idéntica. Cancelación y
contexto obsoleto usan los estados/errores conservadores existentes; no publican
un resultado de sintaxis. Una limpieza incierta sigue bloqueando nuevas copias.

Evidencia: lenguaje, parser/versión, hash analizado, propuesta y validación fuente,
IDs/versiones, fecha, original revalidado y copia eliminada. Máximo un diagnóstico
de mensaje fijo de hasta 160 caracteres, con línea/columna basadas en uno cuando
estén disponibles o `null` si faltan. No se reproducen mensajes crudos del parser,
fragmentos de código, rutas internas o stacks. La UI renderiza texto escapado,
con etiquetas, foco, estado de carga y resultados responsive; no hay botón Aplicar.

**Sintaxis válida no equivale a código funcional.** No acredita lógica, tipado,
dependencias, seguridad del programa, rendimiento ni comportamiento en ejecución.
No compila, ejecuta tests ni llama scripts/configuraciones del proyecto. Los
registros siguen siendo volátiles y compartidos conforme al modelo existente;
no hay SQLite nuevo, migraciones ni recuperación automática tras una caída.
La capacidad siguiente sería incorporar verificaciones estáticas adicionales
acotadas, con configuración propia y sin scripts del proyecto. Despliegue sigue
NO-GO y requiere aceptación/plan separados; Meta A permanece pospuesta.
