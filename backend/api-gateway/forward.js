// Forward function to forward http request to socket handler
import { callService } from './server.js';

export async function forward(res, serviceName, path, options = {}) {
  try {
    const { status, data } = await callService(serviceName, path, options);
    if (status === 204) {
      return res.status(204).end();
    }
    res.status(status).json(data);
  } catch {
    res.status(502).json({
      error: `The API Gateway could not reach the ${serviceName} service.`,
    });
  }
}
