export function formatCreatedDay(date = new Date()) {
    return `${date.toISOString().slice(0, 23)}000 UTC`
}
