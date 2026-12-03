import express from "express"
import bcrypt from "bcryptjs"
import jwt from "jsonwebtoken"
import fs from "fs"
import path from "path"
import db from "../database.js"
import { autenticarToken } from "../middlewares/autenticacao.js"
import { apenasAdmin as autorizarAdmin } from "../middlewares/autorizacao.js"
// AJUSTE o caminho se o seu multer.js estiver em outra pasta
import upload, { pastaUsuarios } from "../config/multer.js"

import {
    CAMPOS_MEDICO_AGENDAMENTO_SQL,
    JOINS_MEDICO_AGENDAMENTO_SQL,
    STATUS_AGENDAMENTOS_ABERTOS_SQL,
    dataHoraAtualClinica
} from "../services/agendamentosConsulta.service.js"

const router = express.Router()

// Colunas que podem ser devolvidas ao cliente (nunca incluir a senha)
// data_nascimento sai como texto 'YYYY-MM-DD' para evitar deslocamento de fuso horário no JSON
const COLUNAS_PUBLICAS =
    "id, nome, email, telefone, cpf, DATE_FORMAT(data_nascimento, '%Y-%m-%d') as data_nascimento, sexo, foto_perfil, tipo, ativo, criado_em, atualizado_em"

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

// Mesmos valores do ENUM da tabela (minúsculos)
const SEXOS_VALIDOS = ["masculino", "feminino", "outro"]


/* ---------------------------- Funções auxiliares ---------------------------- */

const apenasDigitos = (valor) => String(valor ?? "").replace(/\D/g, "")

function dataIsoValida(texto) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(texto)) return false

    const [ano, mes, dia] = texto.split("-").map(Number)
    const data = new Date(Date.UTC(ano, mes - 1, dia))

    return (
        ano >= 1900 &&
        data.getUTCFullYear() === ano &&
        data.getUTCMonth() === mes - 1 &&
        data.getUTCDate() === dia &&
        data <= new Date()
    )
}

// Confere os dois dígitos verificadores do CPF (recebe só números)
function cpfValido(cpf) {
    // 11 dígitos e não pode ser tudo igual (111.111.111-11 etc.)
    if (cpf.length !== 11 || /^(\d)\1{10}$/.test(cpf)) return false

    const calcularDigito = (quantidade) => {
        let soma = 0
        for (let i = 0; i < quantidade; i++) {
            soma += Number(cpf[i]) * (quantidade + 1 - i)
        }
        const resto = (soma * 10) % 11
        return resto === 10 ? 0 : resto
    }

    return calcularDigito(9) === Number(cpf[9]) && calcularDigito(10) === Number(cpf[10])
}

// Descobre qual campo UNIQUE deu erro (email, cpf ou telefone)
function mensagemDuplicado(error) {
    const chave = (error.sqlMessage || "").match(/for key '(?:\w+\.)?(\w+)'/)?.[1]

    if (chave === "cpf") return "Este CPF já está cadastrado"
    if (chave === "telefone") return "Este telefone já está cadastrado"
    return "Este e-mail já está cadastrado"
}

// No banco guardamos só o caminho (/uploads/usuarios/arquivo.jpg).
// Ao responder, montamos o endereço completo para o app conseguir abrir a imagem.
function comUrlDaFoto(req, usuario) {
    if (usuario && usuario.foto_perfil) {
        usuario.foto_perfil = `${req.protocol}://${req.get("host")}${usuario.foto_perfil}`
    }
    return usuario
}

// Apaga a foto antiga do disco (basename impede sair da pasta de uploads)
function apagarFoto(caminho) {
    if (!caminho) return

    fs.unlink(path.join(pastaUsuarios, path.basename(caminho)), () => { })
}

// Lê os dados do token (o autenticarToken já garantiu que ele é válido)
function dadosDoToken(req) {
    try {
        const token = (req.headers.authorization || "").replace("Bearer ", "")
        return jwt.verify(token, process.env.JWT_SECRET)
    } catch (error) {
        return null
    }
}

// Só um administrador pode passar
function apenasAdmin(req, res, next) {
    const logado = dadosDoToken(req)

    if (!logado) {
        return res.status(401).json({ erro: "Token inválido" })
    }

    if (logado.tipo !== "admin") {
        return res.status(403).json({ erro: "Acesso permitido apenas para administradores" })
    }

    next()
}

// Só o próprio usuário (ou um administrador) pode passar
function apenasDonoOuAdmin(req, res, next) {
    const logado = dadosDoToken(req)

    if (!logado) {
        return res.status(401).json({ erro: "Token inválido" })
    }

    const ehDono = String(logado.id) === String(req.params.id)

    if (!ehDono && logado.tipo !== "admin") {
        return res.status(403).json({ erro: "Você não tem permissão para acessar este perfil" })
    }

    next()
}

// Recebe a imagem e devolve erro amigável (formato inválido, arquivo grande demais)
function receberFoto(req, res, next) {
    upload.single("foto")(req, res, (erro) => {
        if (erro) {
            const mensagem = erro.code === "LIMIT_FILE_SIZE"
                ? "A imagem deve ter no máximo 5 MB"
                : erro.message

            return res.status(400).json({ erro: mensagem })
        }

        next()
    })
}


/* --------------------------------- Rotas --------------------------------- */

// lista todos os usuários (somente administrador)
router.get("/", autenticarToken, apenasAdmin, async (req, res) => {
    try {
        const sql = `select ${COLUNAS_PUBLICAS} from usuarios order by id desc`

        const [usuarios] = await db.query(sql)

        return res.json(usuarios.map((usuario) => comUrlDaFoto(req, usuario)))

    } catch (error) {
        console.error(error)
        return res.status(500).json({
            erro: "Erro ao listar os usuários."
        })
    }
})

// Lista pacientes e indicadores para o gerenciamento administrativo.
router.get("/pacientes", autenticarToken, autorizarAdmin, async (req, res) => {
    const { busca = "", status = "todos", pagina = "1", limite = "20" } = req.query
    if (
        typeof busca !== "string" || busca.length > 150 ||
        !["todos", "ativo", "inativo"].includes(status) ||
        typeof pagina !== "string" || !/^[1-9]\d*$/.test(pagina) || Number(pagina) > 2147483647 ||
        typeof limite !== "string" || !/^[1-9]\d*$/.test(limite) || Number(limite) > 100
    ) {
        return res.status(400).json({ erro: "Parâmetros inválidos para listar pacientes." })
    }

    const filtros = []
    const parametros = []
    if (status !== "todos") {
        filtros.push("(COALESCE(ativo, 0) <> 0) = ?")
        parametros.push(status === "ativo" ? 1 : 0)
    }

    const termo = busca.trim()
    if (termo) {
        const padrao = `%${termo.replace(/[!%_]/g, "!$&")}%`
        const campos = ["nome LIKE ? ESCAPE '!'", "email LIKE ? ESCAPE '!'"]
        parametros.push(padrao, padrao)

        const cpf = apenasDigitos(termo)
        if (/^[\d.\s-]+$/.test(termo) && cpf) {
            campos.push("REPLACE(REPLACE(REPLACE(cpf, '.', ''), '-', ''), ' ', '') LIKE ?")
            parametros.push(`%${cpf}%`)
        }
        filtros.push(`(${campos.join(" OR ")})`)
    }

    const tamanhoPagina = Number(limite)
    const offset = (Number(pagina) - 1) * tamanhoPagina

    try {
        const [linhas] = await db.execute(`
            WITH pacientes AS (
                SELECT id, nome, email, foto_perfil, ativo,
                       (${filtros.join(" AND ") || "TRUE"}) AS corresponde
                FROM usuarios
                WHERE tipo = 'paciente'
            ),
            contagens AS (
                SELECT COUNT(*) AS total,
                       COUNT(CASE WHEN ativo <> 0 THEN 1 END) AS ativos,
                       COUNT(CASE WHEN corresponde THEN 1 END) AS resultados
                FROM pacientes
            ),
            pagina_pacientes AS (
                SELECT id, nome, email, foto_perfil, ativo
                FROM pacientes
                WHERE corresponde
                ORDER BY nome, id
                LIMIT ? OFFSET ?
            )
            SELECT p.id, p.nome, p.email, p.foto_perfil,
                   CASE WHEN p.ativo <> 0 THEN 'ativo' ELSE 'inativo' END AS status,
                   (SELECT COUNT(*) FROM agendamentos a WHERE a.paciente_id = p.id) AS consultas,
                   c.total, c.ativos, c.resultados
            FROM contagens c
            LEFT JOIN pagina_pacientes p ON TRUE
            ORDER BY p.nome, p.id
        `, [...parametros, tamanhoPagina, offset])

        const { total, ativos, resultados } = linhas[0]
        const pacientes = linhas
            .filter(({ id }) => id !== null)
            .map(({ id, nome, email, foto_perfil, status, consultas }) =>
                comUrlDaFoto(req, { id, nome, email, foto_perfil, status, consultas })
            )

        res.set("Cache-Control", "no-store")
        return res.json({
            pacientes,
            indicadores: { total, ativos },
            paginacao: { pagina: Number(pagina), limite: tamanhoPagina, total: resultados }
        })
    } catch (error) {
        console.error("Erro ao listar pacientes:", error.code ?? error.name)
        return res.status(500).json({ erro: "Não foi possível carregar os pacientes." })
    }
})

const idPacienteValido = (id) => /^[1-9]\d*$/.test(id) && Number(id) <= 2147483647

// Perfil do paciente e agenda para consulta administrativa.
router.get("/pacientes/:id", autenticarToken, autorizarAdmin, async (req, res) => {
    const { id } = req.params
    if (!idPacienteValido(id)) {
        return res.status(400).json({ erro: "ID do paciente inválido." })
    }

    res.set("Cache-Control", "no-store")

    try {
        const [[paciente]] = await db.execute(`
            SELECT id, nome, email, cpf, telefone, foto_perfil, sexo,
                   DATE_FORMAT(data_nascimento, '%Y-%m-%d') AS data_nascimento,
                   CASE WHEN ativo <> 0 THEN 'ativo' ELSE 'inativo' END AS status
            FROM usuarios
            WHERE id = ? AND tipo = 'paciente'
        `, [Number(id)])

        if (!paciente) {
            return res.status(404).json({ erro: "Paciente não encontrado." })
        }

        const cpf = apenasDigitos(paciente.cpf)
        paciente.cpf = cpf.length === 11 ? `***.${cpf.slice(3, 6)}.${cpf.slice(6, 9)}-**` : null

        const [consultas] = await db.execute(`
            SELECT a.id, a.status, ${CAMPOS_MEDICO_AGENDAMENTO_SQL},
                   DATE_FORMAT(a.data_hora_inicio, '%Y-%m-%d') AS data_local,
                   DATE_FORMAT(a.data_hora_inicio, '%H:%i') AS horario,
                   (a.status IN (${STATUS_AGENDAMENTOS_ABERTOS_SQL}) AND a.data_hora_inicio > ?) AS proxima
            FROM agendamentos a
            ${JOINS_MEDICO_AGENDAMENTO_SQL}
            WHERE a.paciente_id = ?
            ORDER BY a.data_hora_inicio, a.id
        `, [dataHoraAtualClinica(), paciente.id])

        const proximas = []
        const historico = []
        let concluidas = 0
        for (const { proxima, ...consulta } of consultas) {
            if (consulta.status === "concluido") concluidas += 1
            if (proxima) proximas.push(consulta)
            else historico.push(consulta)
        }

        return res.json({
            paciente: comUrlDaFoto(req, paciente),
            indicadores: { total: consultas.length, concluidas, proximas: proximas.length },
            proximas,
            historico: historico.reverse()
        })
    } catch (error) {
        console.error("Erro ao consultar o perfil do paciente:", error.code ?? error.name)
        return res.status(500).json({ erro: "Não foi possível carregar o perfil do paciente." })
    }
})

// busca um usuário (o próprio ou admin)
router.get("/:id", autenticarToken, apenasDonoOuAdmin, async (req, res) => {

    try {
        const { id } = req.params
        const sql = `select ${COLUNAS_PUBLICAS} from usuarios where id = ?`

        const [resultado] = await db.query(sql, [id])

        if (resultado.length === 0) {
            return res.status(404).json({
                erro: "Usuário não encontrado"
            })
        }

        return res.json(comUrlDaFoto(req, resultado[0]))
    } catch (error) {
        console.error(error)
        return res.status(500).json({
            erro: "Erro ao buscar este usuário"
        })
    }
})


// cadastro do usuario no sistema (sempre entra como "paciente", que é o padrão do banco)
router.post("/", async (req, res) => {
    try {
        const corpo = req.body || {}
        const nome = String(corpo.nome ?? corpo.name ?? "").trim()
        const email = String(corpo.email ?? "").trim().toLowerCase()
        const senha = String(corpo.senha ?? corpo.password ?? "")
        const telefone = apenasDigitos(corpo.telefone)
        const cpf = apenasDigitos(corpo.cpf)
        const dataNascimento = String(corpo.data_nascimento ?? "").trim()
        const sexo = String(corpo.sexo ?? "").trim().toLowerCase()

        if (!nome || !email || !senha || !telefone || !cpf || !dataNascimento || !sexo) {
            return res.status(400).json({
                erro: "Preencha todos os campos para finalizar o cadastro"
            })
        }

        if (nome.length < 3) {
            return res.status(400).json({
                erro: "Informe seu nome completo"
            })
        }

        if (!EMAIL_REGEX.test(email)) {
            return res.status(400).json({
                erro: "Informe um e-mail válido"
            })
        }

        if (senha.length < 8) {
            return res.status(400).json({
                erro: "A senha deve ter no mínimo 8 caracteres"
            })
        }

        if (telefone.length < 10 || telefone.length > 11) {
            return res.status(400).json({
                erro: "Informe um telefone válido com DDD"
            })
        }

        if (!cpfValido(cpf)) {
            return res.status(400).json({
                erro: "Informe um CPF válido"
            })
        }

        if (!dataIsoValida(dataNascimento)) {
            return res.status(400).json({
                erro: "Informe uma data de nascimento válida"
            })
        }

        if (!SEXOS_VALIDOS.includes(sexo)) {
            return res.status(400).json({
                erro: "Opção de sexo inválida"
            })
        }

        const senhaCriptografada = await bcrypt.hash(senha, 10)

        // foto_perfil fica vazia (é enviada depois, pelo perfil)
        // tipo = 'paciente' e ativo = true são os padrões do banco
        const sql = `insert into usuarios (nome, email, senha, telefone, cpf, data_nascimento, sexo)
                     values (?,?,?,?,?,?,?)`

        const [resultado] = await db.query(sql, [
            nome, email, senhaCriptografada, telefone, cpf, dataNascimento, sexo
        ])

        const [usuarioCriado] = await db.query(
            `select ${COLUNAS_PUBLICAS} from usuarios where id = ?`, [resultado.insertId])

        return res.status(201).json(usuarioCriado[0])

    } catch (error) {
        // email, cpf e telefone são UNIQUE no banco: ele mesmo barra os repetidos
        if (error.code === "ER_DUP_ENTRY") {
            return res.status(409).json({
                erro: mensagemDuplicado(error)
            })
        }

        console.error(error)
        return res.status(500).json({
            erro: "Erro ao cadastrar o usuário"
        })
    }
})


// login do usuario (somente e-mail e senha)
router.post("/login", async (req, res) => {
    try {
        const corpo = req.body || {}
        const email = String(corpo.email ?? "").trim().toLowerCase()
        const senha = String(corpo.senha ?? "")

        if (!email || !senha) {
            return res.status(400).json({
                erro: "Email e senha são obrigatórios"
            })
        }

        if (!process.env.JWT_SECRET) {
            console.error("JWT_SECRET não está definido no .env")
            return res.status(500).json({
                erro: "Erro de configuração do servidor"
            })
        }

        // Já busca o usuário completo para o app guardar todos os dados
        const [usuarios] = await db.query(
            `select ${COLUNAS_PUBLICAS}, senha from usuarios where email = ?`,
            [email]
        )

        // Mesma mensagem para e-mail inexistente e senha errada (não revela quais e-mails existem)
        if (usuarios.length === 0) {
            return res.status(401).json({
                erro: "Email ou senha inválidos"
            })
        }

        const usuario = usuarios[0]

        const senhaValida = await bcrypt.compare(senha, usuario.senha)

        if (!senhaValida) {
            return res.status(401).json({
                erro: "Email ou senha inválidos"
            })
        }

        if (!usuario.ativo) {
            return res.status(403).json({
                erro: "Sua conta está desativada. Entre em contato com a clínica."
            })
        }

        const token = jwt.sign(
            {
                id: usuario.id,
                email: usuario.email,
                tipo: usuario.tipo
            },
            process.env.JWT_SECRET,
            {
                expiresIn: "7d"
            }
        )

        // O hash da senha nunca sai do servidor
        delete usuario.senha

        return res.json({
            usuario: comUrlDaFoto(req, usuario),
            token
        })

    } catch (error) {
        console.error(error)
        return res.status(500).json({
            erro: "Erro ao fazer login"
        })
    }
})


router.put("/me/senha", autenticarToken, apenasAdmin, async (req, res) => {
    const { senha_atual: senhaAtual, nova_senha: novaSenha } = req.body ?? {}

    if (typeof senhaAtual !== "string" || !senhaAtual || typeof novaSenha !== "string" || novaSenha.length < 8) {
        return res.status(400).json({ erro: "Informe a senha atual e uma nova senha com pelo menos 8 caracteres." })
    }
    if (Buffer.byteLength(novaSenha, "utf8") > 72) {
        return res.status(400).json({ erro: "A nova senha excede o limite de 72 bytes." })
    }

    try {
        const id = req.usuario.id
        const [[admin]] = await db.execute(
            "SELECT senha FROM usuarios WHERE id = ? AND tipo = 'admin' AND ativo = TRUE",
            [id]
        )
        if (!admin) {
            return res.status(403).json({ erro: "Conta administrativa indisponível." })
        }
        if (!await bcrypt.compare(senhaAtual, admin.senha)) {
            return res.status(400).json({ erro: "A senha atual está incorreta." })
        }
        if (await bcrypt.compare(novaSenha, admin.senha)) {
            return res.status(400).json({ erro: "Escolha uma senha diferente da atual." })
        }

        const senhaHash = await bcrypt.hash(novaSenha, 10)
        const [resultado] = await db.execute(
            "UPDATE usuarios SET senha = ? WHERE id = ? AND tipo = 'admin' AND ativo = TRUE AND BINARY senha = ?",
            [senhaHash, id, admin.senha]
        )
        if (resultado.affectedRows === 0) {
            return res.status(409).json({ erro: "A conta mudou durante o envio. Tente novamente." })
        }

        return res.json({ mensagem: "Senha alterada com sucesso." })
    } catch (error) {
        console.error("Erro ao alterar a senha do administrador:", error.code ?? error.name)
        return res.status(500).json({ erro: "Não foi possível alterar a senha." })
    }
})

// edição dos dados do usuario
// (CPF, tipo e ativo não são editados por aqui; a foto tem rota própria)
router.put("/:id", autenticarToken, apenasDonoOuAdmin, async (req, res) => {
    try {
        const corpo = req.body || {}
        const { id } = req.params

        const nome = String(corpo.nome ?? corpo.name ?? "").trim()
        const email = String(corpo.email ?? "").trim().toLowerCase()
        const senha = String(corpo.senha ?? "")

        if (!nome || !email) {
            return res.status(400).json({
                erro: "Nome e email são obrigatórios para atualizar os dados do seu perfil"
            })
        }

        if (nome.length < 3) {
            return res.status(400).json({
                erro: "Informe seu nome completo"
            })
        }

        if (!EMAIL_REGEX.test(email)) {
            return res.status(400).json({
                erro: "Informe um e-mail válido"
            })
        }

        // Monta o UPDATE só com o que foi enviado
        const campos = ["nome = ?", "email = ?"]
        const parametros = [nome, email]

        if (senha) {
            const [[conta]] = await db.execute("SELECT tipo FROM usuarios WHERE id = ?", [id])
            if (conta?.tipo === "admin") {
                return res.status(403).json({ erro: "Altere a senha administrativa pelo menu Segurança e senha." })
            }
            if (senha.length < 8) {
                return res.status(400).json({
                    erro: "A senha deve ter no mínimo 8 caracteres"
                })
            }

            campos.push("senha = ?")
            parametros.push(await bcrypt.hash(senha, 10))
        }

        if (corpo.telefone !== undefined) {
            const telefone = apenasDigitos(corpo.telefone)

            if (telefone && (telefone.length < 10 || telefone.length > 11)) {
                return res.status(400).json({
                    erro: "Informe um telefone válido com DDD"
                })
            }

            campos.push("telefone = ?")
            parametros.push(telefone || null)
        }

        if (corpo.data_nascimento !== undefined) {
            const dataNascimento = String(corpo.data_nascimento ?? "").trim()

            if (dataNascimento && !dataIsoValida(dataNascimento)) {
                return res.status(400).json({
                    erro: "Informe uma data de nascimento válida"
                })
            }

            campos.push("data_nascimento = ?")
            parametros.push(dataNascimento || null)
        }

        if (corpo.sexo !== undefined) {
            const sexo = String(corpo.sexo ?? "").trim().toLowerCase()

            if (sexo && !SEXOS_VALIDOS.includes(sexo)) {
                return res.status(400).json({
                    erro: "Opção de sexo inválida"
                })
            }

            campos.push("sexo = ?")
            parametros.push(sexo || null)
        }

        // atualizado_em muda sozinho (ON UPDATE CURRENT_TIMESTAMP na tabela)
        const sql = `update usuarios set ${campos.join(", ")} where id = ?`
        parametros.push(id)

        const [resultadoUser] = await db.query(sql, parametros)

        if (resultadoUser.affectedRows === 0) {
            return res.status(404).json({
                erro: "Usuário não encontrado"
            })
        }

        // Devolve o usuário completo (com id), senão o app perde o id da sessão
        const [usuarioEditado] = await db.query(
            `select ${COLUNAS_PUBLICAS} from usuarios where id = ?`,
            [id]
        )

        return res.json(comUrlDaFoto(req, usuarioEditado[0]))

    } catch (error) {
        if (error.code === "ER_DUP_ENTRY") {
            return res.status(409).json({
                erro: mensagemDuplicado(error)
            })
        }

        console.error(error)
        return res.status(500).json({
            erro: "Erro ao editar os dados do perfil"
        })
    }
})


// troca a foto de perfil (o app envia o arquivo no campo "foto")
router.put("/:id/foto", autenticarToken, apenasDonoOuAdmin, receberFoto, async (req, res) => {
    try {
        const { id } = req.params

        if (!req.file) {
            return res.status(400).json({
                erro: "Envie uma imagem"
            })
        }

        const novaFoto = `/uploads/usuarios/${req.file.filename}`

        const [atual] = await db.query("select foto_perfil from usuarios where id = ?", [id])

        if (atual.length === 0) {
            apagarFoto(novaFoto)
            return res.status(404).json({
                erro: "Usuário não encontrado"
            })
        }

        await db.query("update usuarios set foto_perfil = ? where id = ?", [novaFoto, id])

        // Só apaga a antiga depois que a nova foi salva no banco
        apagarFoto(atual[0].foto_perfil)

        const [usuarioEditado] = await db.query(
            `select ${COLUNAS_PUBLICAS} from usuarios where id = ?`,
            [id]
        )

        return res.json(comUrlDaFoto(req, usuarioEditado[0]))

    } catch (error) {
        console.error(error)
        return res.status(500).json({
            erro: "Erro ao atualizar a foto de perfil"
        })
    }
})


// Desativa a conta sem apagar o cadastro ou seus agendamentos.
function desativarUsuario(somentePaciente = false) {
    return async (req, res) => {
        const { id } = req.params
        if (somentePaciente && !idPacienteValido(id)) {
            return res.status(400).json({ erro: "ID do paciente inválido." })
        }

        try {
            const escopo = somentePaciente ? " AND tipo = 'paciente'" : ""
            const [resultado] = await db.execute(
                `UPDATE usuarios SET ativo = FALSE WHERE id = ?${escopo}`,
                [id]
            )

            if (resultado.affectedRows === 0) {
                return res.status(404).json({
                    erro: somentePaciente ? "Paciente não encontrado." : "Usuário não encontrado"
                })
            }

            return res.json({ mensagem: "Conta desativada com sucesso" })
        } catch (error) {
            console.error("Erro ao desativar conta:", error.code ?? error.name)
            return res.status(500).json({ erro: "Não foi possível desativar a conta." })
        }
    }
}

router.delete("/pacientes/:id", autenticarToken, autorizarAdmin, desativarUsuario(true))
router.delete("/:id", autenticarToken, apenasDonoOuAdmin, desativarUsuario())

export default router
