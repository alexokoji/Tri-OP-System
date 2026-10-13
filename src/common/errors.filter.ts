import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';

/** Maps database errors to meaningful HTTP responses; everything else is a safe 500. */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private log = new Logger('Errors');
  catch(e: any, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse();
    if (e instanceof HttpException) {
      const body = e.getResponse();
      return res.status(e.getStatus()).json(typeof body === 'string' ? { statusCode: e.getStatus(), message: body } : body);
    }
    const code = e?.code as string | undefined;
    if (code === '23505') return res.status(409).json({ statusCode: 409, message: 'Conflict: a record with these details already exists', detail: e.detail });
    if (code === '23503') return res.status(422).json({ statusCode: 422, message: 'Referenced record does not exist' });
    if (code === '23514' || code === '23502') return res.status(422).json({ statusCode: 422, message: e.message });
    if (code === '42501') return res.status(403).json({ statusCode: 403, message: e.message || 'Forbidden' });
    if (code === '22P02') return res.status(400).json({ statusCode: 400, message: 'Malformed identifier or value' });
    this.log.error(e?.stack || String(e));
    res.status(HttpStatus.INTERNAL_SERVER_ERROR).json({ statusCode: 500, message: 'Internal server error' });
  }
}
