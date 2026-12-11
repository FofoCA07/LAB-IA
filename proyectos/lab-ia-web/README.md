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
