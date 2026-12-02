import db from "../database.js"

const relogioClinica = new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23"
})

const fontesOcupacao = [
    ["bloqueios_agenda", "o.ativo = TRUE"],
    ["agendamentos", "o.status <> 'cancelado'"]
]

function adicionarDias(data, dias) {
    const dia = new Date(`${data}T00:00:00Z`)
    dia.setUTCDate(dia.getUTCDate() + dias)
    return dia.toISOString().slice(0, 10)
}

function diaDaSemana(data) {
    return new Date(`${data}T00:00:00Z`).getUTCDay()
}

function agoraNaClinica(agora) {
    const partes = Object.fromEntries(
        relogioClinica.formatToParts(agora).map(({ type, value }) => [type, value])
    )
    return `${partes.year}-${partes.month}-${partes.day} ${partes.hour}:${partes.minute}:${partes.second}`
}

function horaParaSegundos(hora) {
    const [h, m, s = 0] = hora.split(":").map(Number)
    return h * 3600 + m * 60 + s
}

function segundosParaHora(segundos) {
    return [
        Math.floor(segundos / 3600),
        Math.floor((segundos % 3600) / 60),
        segundos % 60
    ].map(valor => String(valor).padStart(2, "0")).join(":")
}

function gerarHorarios(data, disponibilidades, ocupacoes, momentoAtual) {
    const horarios = []

    for (const disp of disponibilidades) {
        const inicio = horaParaSegundos(disp.hora_inicio)
        const fim = horaParaSegundos(disp.hora_fim)
        const duracao = Number(disp.duracao_consulta_minutos) * 60
        const intervalo = Number(disp.intervalo_minutos) * 60

        if (!Number.isInteger(duracao) || duracao <= 0 ||
            !Number.isInteger(intervalo) || intervalo < 0) {
            continue
        }

        for (let atual = inicio; atual + duracao <= fim; atual += duracao + intervalo) {
            const inicioConsulta = `${data} ${segundosParaHora(atual)}`
            if (inicioConsulta <= momentoAtual) continue

            const fimConsulta = `${data} ${segundosParaHora(atual + duracao)}`
            const ocupado = ocupacoes.some(({ inicio, fim }) =>
                inicio < fimConsulta && fim > inicioConsulta
            )
            if (!ocupado) horarios.push({ inicio: inicioConsulta, fim: fimConsulta })
        }
    }

    horarios.sort((a, b) => a.inicio.localeCompare(b.inicio))
    return horarios.filter((horario, i) => i === 0 || horario.inicio !== horarios[i - 1].inicio)
}

async function buscarOcupacoes({ escopo, filtros, parametros, inicio, fim }) {
    const fontes = await Promise.all(fontesOcupacao.map(async ([tabela, condicao]) => {
        const [periodos] = await db.query(
            `SELECT o.medico_id,
                    DATE_FORMAT(o.data_hora_inicio, '%Y-%m-%d %H:%i:%s') AS inicio,
                    DATE_FORMAT(o.data_hora_fim, '%Y-%m-%d %H:%i:%s') AS fim
             FROM ${tabela} o
             ${escopo}
             WHERE ${filtros} AND ${condicao}
               AND o.data_hora_inicio < ? AND o.data_hora_fim > ?`,
            [...parametros, fim, inicio]
        )
        return periodos
    }))
    return fontes.flat()
}

export async function gerarHorariosDoDia(medicoId, data) {
    const [disponibilidades] = await db.query(
        `SELECT hora_inicio, hora_fim, duracao_consulta_minutos, intervalo_minutos
         FROM disponibilidades_medicos
         WHERE medico_id = ? AND dia_semana = ? AND ativo = TRUE
         ORDER BY hora_inicio ASC`,
        [medicoId, diaDaSemana(data)]
    )
    if (disponibilidades.length === 0) return []

    const ocupacoes = await buscarOcupacoes({
        escopo: "",
        filtros: "o.medico_id = ?",
        parametros: [medicoId],
        inicio: `${data} 00:00:00`,
        fim: `${adicionarDias(data, 1)} 00:00:00`
    })

    // Mantém o relógio local utilizado pelas rotas já existentes.
    const agora = new Date()
    const dataLocal = [agora.getFullYear(), agora.getMonth() + 1, agora.getDate()]
        .map(valor => String(valor).padStart(2, "0")).join("-")
    const horaLocal = [agora.getHours(), agora.getMinutes(), agora.getSeconds()]
        .map(valor => String(valor).padStart(2, "0")).join(":")

    return gerarHorarios(data, disponibilidades, ocupacoes, `${dataLocal} ${horaLocal}`)
}

function intervaloDeBusca(hoje, periodo) {
    switch (periodo) {
        case "hoje": return [hoje, adicionarDias(hoje, 1)]
        case "amanha": return [adicionarDias(hoje, 1), adicionarDias(hoje, 2)]
        case "semana": return [hoje, adicionarDias(hoje, (7 - diaDaSemana(hoje)) % 7 + 1)]
        default: return [hoje, adicionarDias(hoje, 30)]
    }
}

function agruparPorMedico(linhas) {
    const grupos = new Map()
    for (const linha of linhas) {
        if (!grupos.has(linha.medico_id)) grupos.set(linha.medico_id, [])
        grupos.get(linha.medico_id).push(linha)
    }
    return grupos
}

export async function listarProximasDisponibilidades({ periodo, especialidadeId, medicoId, limite, pagina }) {
    const momentoAtual = agoraNaClinica(new Date())
    const [primeiroDia, fimExclusivo] = intervaloDeBusca(momentoAtual.slice(0, 10), periodo)
    const inicio = `${primeiroDia} 00:00:00`
    const fim = `${fimExclusivo} 00:00:00`
    const joins = `
        INNER JOIN usuarios u ON u.id = m.usuario_id
        INNER JOIN especialidades e ON e.id = m.especialidade_id`
    const condicoes = ["u.ativo = TRUE", "u.tipo = 'medico'", "e.ativo = TRUE"]
    const parametros = []

    if (especialidadeId !== undefined) {
        condicoes.push("e.id = ?")
        parametros.push(especialidadeId)
    }
    if (medicoId !== undefined) {
        condicoes.push("m.id = ?")
        parametros.push(medicoId)
    }
    const filtros = condicoes.join(" AND ")

    const [disponibilidades] = await db.query(
        `SELECT m.id AS medico_id, u.nome AS nome_medico, COALESCE(m.foto_perfil, u.foto_perfil) AS foto,
                e.id AS especialidade_id, e.nome AS especialidade,
                d.dia_semana, d.hora_inicio, d.hora_fim,
                d.duracao_consulta_minutos, d.intervalo_minutos
         FROM disponibilidades_medicos d
         INNER JOIN medicos m ON m.id = d.medico_id
         ${joins}
         WHERE ${filtros} AND d.ativo = TRUE
         ORDER BY m.id, d.dia_semana, d.hora_inicio, d.id`,
        parametros
    )

    const grupos = []
    if (disponibilidades.length > 0) {
        const ocupacoes = agruparPorMedico(await buscarOcupacoes({
            escopo: `INNER JOIN medicos m ON m.id = o.medico_id ${joins}`,
            filtros,
            parametros,
            inicio: inicio > momentoAtual ? inicio : momentoAtual,
            fim
        }))

        for (const [id, expediente] of agruparPorMedico(disponibilidades)) {
            const { nome_medico, foto, especialidade_id, especialidade } = expediente[0]
            const ocupacoesMedico = ocupacoes.get(id) ?? []
            for (let data = primeiroDia; data < fimExclusivo; data = adicionarDias(data, 1)) {
                const diaSemana = diaDaSemana(data)
                const expedienteDoDia = expediente.filter(disp => disp.dia_semana === diaSemana)
                if (expedienteDoDia.length === 0) continue

                const inicioDia = `${data} 00:00:00`
                const fimDia = `${adicionarDias(data, 1)} 00:00:00`
                const ocupacoesDoDia = ocupacoesMedico.filter(
                    ocupacao => ocupacao.inicio < fimDia && ocupacao.fim > inicioDia
                )
                const horarios = gerarHorarios(data, expedienteDoDia, ocupacoesDoDia, momentoAtual)
                if (horarios.length === 0) continue

                const horariosDisponiveis = []
                let fimAnterior = ""
                for (const horario of horarios) {
                    // Protege a listagem contra expedientes legados com sobreposição.
                    if (horario.inicio < fimAnterior) continue
                    horariosDisponiveis.push(horario.inicio.slice(11, 16))
                    fimAnterior = horario.fim
                }

                grupos.push({
                    primeiroHorario: horarios[0].inicio,
                    resultado: {
                        medico_id: id, nome_medico, foto, especialidade_id, especialidade, data,
                        horarios_disponiveis: horariosDisponiveis
                    }
                })
            }
        }
    }

    grupos.sort((a, b) =>
        a.primeiroHorario.localeCompare(b.primeiroHorario) ||
        a.resultado.medico_id - b.resultado.medico_id
    )
    const deslocamento = (pagina - 1) * limite
    return {
        grupos: grupos.slice(deslocamento, deslocamento + limite).map(grupo => grupo.resultado),
        paginacao: {
            total: grupos.length,
            pagina,
            limite,
            tem_proxima_pagina: deslocamento + limite < grupos.length
        }
    }
}

