import 'dotenv/config';
import { createApp } from './server/app.ts';

const PORT = Number(process.env.PORT || 3000);

createApp()
  .then((app) => {
    app.listen(PORT, '0.0.0.0', () => {
      console.log(`[BHXH] Server running at http://0.0.0.0:${PORT}`);
    });
  })
  .catch((err) => {
    console.error('[BHXH] Fatal startup error:', err);
    process.exit(1);
  });
