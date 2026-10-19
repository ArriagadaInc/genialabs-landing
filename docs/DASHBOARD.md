# Dashboard del asistente

La aplicación está en `/dashboard` y usa la tabla existente `voice_conversations` sin migraciones ni permisos públicos adicionales.

## Activación en Netlify

1. Conserva `SUPABASE_URL` y `SUPABASE_SECRET_KEY` del asistente en las variables del servidor.
2. Añade `DASHBOARD_PASSWORD`: una clave aleatoria de al menos 20 caracteres. No la agregues al repositorio ni uses prefijos de variables públicas.
3. Ejecuta un nuevo despliegue y abre `/dashboard`. Ingresa esa clave.

La clave se mantiene únicamente en memoria del navegador hasta cerrar sesión o recargar. Todas las consultas están autenticadas en una función Netlify; las respuestas no se cachean. La clave Supabase nunca llega al cliente. El endpoint tiene un límite de 60 solicitudes por minuto e IP en Netlify. El acceso es compartido para operadores; no incluye cuentas individuales ni auditoría por usuario. Rotar la variable y desplegar revoca la clave anterior.

## Datos e interpretación

Las métricas cuentan sesiones iniciadas en el período móvil seleccionado, incluyendo sesiones sin mensajes. Las duraciones provienen del registro del asistente. Finalizada indica cierre técnico, no conversión. Las transcripciones son texto enviado por el cliente, no audio ni contenido verificado. Las fechas se presentan en America/Santiago.

Se cargan 500 sesiones por página, de más reciente a más antigua. Cuando hay más, el aviso indica que las métricas son parciales: usa «Cargar más conversaciones» hasta completar el período. Búsqueda y filtros operan sobre las sesiones cargadas; buscan ID y resumen, no toda la transcripción. El detalle se consulta por separado al seleccionar una conversación.

## Verificación local

Configura las tres variables en el entorno de tu terminal, ejecuta `npm run build` y `npm run preview`, y abre `http://127.0.0.1:4173/dashboard`. No uses `npm run serve` para consultar datos: ese servidor solo entrega archivos estáticos. Ejecuta `npm test` para las comprobaciones del endpoint y del asistente.
