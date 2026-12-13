// Запускаем исходные функции конструктора без сети и без инициализации WebGL.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const input = JSON.parse(fs.readFileSync(0, 'utf8'));
const context = {
    input, URLSearchParams, location: {protocol: 'http:', search: ''},
    window: {addEventListener() {}},
    document: {body: {classList: {toggle() {}}}, querySelectorAll: () => [], addEventListener() {}}
};
vm.createContext(context);
const source = path.join(__dirname, '..', 'static', 'app.js');
vm.runInContext(fs.readFileSync(source, 'utf8'), context, {filename: source});
const results = vm.runInContext(`
    applyCatalog(input.catalog);
    input.builds.map(({satellite_type, modules, orbit}) => {
        modulesDB = modulesByType[satellite_type];
        const t = computeTelemetry(satellite_type, modules, modulesDB, orbit);
        const checks = preflightChecks(satellite_type, modules, orbit, t);
        return {
            ready: checks.every(check => check.ok),
            mass: t.wetMass, energy: t.balance, battery_need_wh: t.needCap, period: t.periodMin
        };
    })
`, context);
process.stdout.write(JSON.stringify(results));
