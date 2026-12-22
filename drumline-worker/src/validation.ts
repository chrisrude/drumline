import { UserId } from '@chrisrude/drumline-lib';

export { is_private_uuid };

// UserId makes a new uuid if it's given anything but a valid private one (a v4)
const is_private_uuid = (value: unknown): value is string =>
    typeof value === 'string' && new UserId(value).private_uuid === value;
