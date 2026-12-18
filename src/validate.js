// Small helper: validate request body with a zod schema, throw 400 if wrong.
const { HttpError } = require('./errors');
function parse(schema, data) {
  const r = schema.safeParse(data);
  if (!r.success) {
    throw new HttpError(400, 'Validation failed',
      r.error.issues.map(i => ({ field: i.path.join('.'), message: i.message })));
  }
  return r.data;
}
module.exports = { parse };
