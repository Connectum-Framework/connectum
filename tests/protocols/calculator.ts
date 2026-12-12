import { Calculator, type Calculator_Expression, type Calculator$Server$Target } from "./gen/calculator.js";

async function evaluate(expr: Calculator_Expression, args: number[]): Promise<number> {
    if (expr._isLiteral) return expr.literal;
    if (expr._isParameter) {
        const value = args[expr.parameter];
        if (value === undefined) throw new RangeError("Unknown parameter");
        return value;
    }
    if (expr._isPreviousResult) return (await expr.previousResult.read().promise()).value;
    const call = expr.call;
    const values = await Promise.all(Array.from(call.params, (item) => evaluate(item, args)));
    const result = await call.function
        .call((params) => {
            const list = params._initParams(values.length);
            for (const [i, value] of values.entries()) list.set(i, value);
        })
        .promise();
    return result.value;
}

function callable(arity: number, fn: (args: number[]) => Promise<number>) {
    return new Calculator.Function.Server({
        async call(params, result) {
            const args = Array.from(params.params);
            if (args.length !== arity) throw new RangeError("Wrong number of parameters");
            result.value = await fn(args);
        },
    }).client();
}

export function calculator(): Calculator$Server$Target {
    return {
        async evaluate(params, result) {
            // Publish the capability immediately so pipelined reads can wait for callbacks.
            let value: Promise<number> | undefined;
            result.value = new Calculator.Value.Server({
                async read(_, output) {
                    value ??= evaluate(params.expression, []);
                    output.value = await value;
                },
            }).client();
        },
        async defFunction(params, result) {
            result.func = callable(params.paramCount, (args) => evaluate(params.body, args));
        },
        async getOperator(params, result) {
            const op = params.op;
            result.func = callable(2, async (args) => {
                const [a, b] = args;
                if (a === undefined || b === undefined) throw new RangeError("Missing operand");
                switch (op) {
                    case Calculator.Operator.ADD:
                        return a + b;
                    case Calculator.Operator.SUBTRACT:
                        return a - b;
                    case Calculator.Operator.MULTIPLY:
                        return a * b;
                    case Calculator.Operator.DIVIDE:
                        return a / b;
                    default:
                        throw new Error("Unknown operator");
                }
            });
        },
    };
}
