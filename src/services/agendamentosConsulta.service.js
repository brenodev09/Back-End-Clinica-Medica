const formatoRelogioClinica = new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23"
});

export function dataHoraAtualClinica() {
    const { year, month, day, hour, minute, second } = Object.fromEntries(
        formatoRelogioClinica.formatToParts(new Date()).map(({ type, value }) => [type, value])
    );
    return `${year}-${month}-${day} ${hour}:${minute}:${second}`;
}

export const STATUS_AGENDAMENTOS_ABERTOS_SQL = "'pendente', 'agendado'";

export const CAMPOS_MEDICO_AGENDAMENTO_SQL = `
    um.nome AS nome_medico,
    COALESCE(m.foto_perfil, um.foto_perfil) AS foto_medico,
    e.nome AS especialidade
`;

export const JOINS_MEDICO_AGENDAMENTO_SQL = `
    INNER JOIN medicos m ON m.id = a.medico_id
    INNER JOIN usuarios um ON um.id = m.usuario_id
    INNER JOIN especialidades e ON e.id = m.especialidade_id
`;
