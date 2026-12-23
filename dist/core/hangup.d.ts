/**
 * Indica se a execução deve sobreviver ao SIGHUP, como sob nohup. O Node restaura a ação padrão do
 * sinal ao iniciar: o SigIgn do próprio processo nunca o mostra, e é preciso procurar outros sinais.
 */
export declare function isHangupIgnored(): boolean;
