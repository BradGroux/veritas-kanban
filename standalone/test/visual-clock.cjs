// In the disposable visual server only. Keep audit and backup dates stable.
const fixed = Date.parse('2026-12-23T12:00:00Z');
global.Date = new Proxy(Date, {
  get(target, key) {
    return key === 'now' ? () => fixed : Reflect.get(target, key);
  },
  construct(target, args) {
    return Reflect.construct(target, args.length ? args : [fixed]);
  },
  apply(target) {
    return new target(fixed).toString();
  },
});
