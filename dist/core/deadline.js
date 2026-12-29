"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.within = void 0;
/** Bound waiting time and clear timers on early completion. Does not cancel the underlying I/O. */
async function within(work, ms, label) {
    if (ms <= 0)
        throw new Error(label + "：时间预算已用完");
    let timer;
    try {
        return await Promise.race([
            Promise.resolve().then(work),
            new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(label + "：等待超时")), ms); }),
        ]);
    }
    finally {
        if (timer)
            clearTimeout(timer);
    }
}
exports.within = within;
