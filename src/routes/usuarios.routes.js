import express from "express"
import bcrypt from "bcryptjs"
import jwt from "jsonwebtoken"
import db from "../database.js"
import { autenticarToken } from "../middlewares/autenticacao.js"

const router = express.Router()

// Colunas que podem ser devolvidas ao cliente (nunca incluir a senha)
// data_nascimento sai como texto 'YYYY-MM-DD' para evitar deslocamento de fuso horário no JSON
const COLUNAS_PUBLICAS =
    "id, nome, email, telefone, cpf, DATE_FORMAT(data_nascimento, '%Y-%m-%d') as data_nascimento, sexo, foto_perfil, tipo, ativo, criado_em, atualizado_em"

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

// AJUSTE conforme os valores aceitos pela coluna "sexo" no seu banco
// (confira com: SHOW COLUMNS FROM usuarios LIKE 'sexo';)
const SEXOS_VALIDOS = ["Feminino", "Masculino", "Outro"]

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

router.get("/", autenticarToken, async (req, res) => {
    try {
        const sql = `select ${COLUNAS_PUBLICAS} from usuarios order by id desc`

        const [usuarios] = await db.query(sql)

        return res.json(usuarios)

    } catch (error) {
        console.error(error)
        return res.status(500).json({
            erro: "Erro ao listar os usuários."
        })
    }
})

router.get("/:id", autenticarToken, async (req, res) => {

    try {
        const { id } = req.params
        const sql = `select ${COLUNAS_PUBLICAS} from usuarios where id = ?`

        const [resultado] = await db.query(sql, [id])

        if (resultado.length === 0) {
            return res.status(404).json({
                mensagem: "Usuário não encontrado"
            })
        }

        return res.json(resultado[0])
    } catch (error) {
        console.error(error)
        return res.status(500).json({
            erro: "Erro ao buscar este usuário"
        })
    }
})


// cadastro do usuario no sistema
router.post("/", async (req, res) => {
    try {
        const corpo = req.body || {}
        const nome = String(corpo.nome ?? corpo.name ?? "").trim()
        const email = String(corpo.email ?? "").trim().toLowerCase()
        const senha = String(corpo.senha ?? corpo.password ?? "")

        if (!nome || !email || !senha) {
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

        const [usuarioExiste] = await db.query('select id from usuarios where email = ?', [email])
        if (usuarioExiste.length > 0) {
            return res.status(409).json({
                mensagem: "Este e-mail já está cadastrado!"
            })
        }

        const senhaCriptografada = await bcrypt.hash(senha, 10)

        // telefone, cpf, data_nascimento, sexo e foto_perfil aceitam NULL,
        // e "tipo" assume 'paciente' por padrão no banco.
        const sql = 'insert into usuarios(nome, email, senha) values (?,?,?)'

        const [resultado] = await db.query(sql, [nome, email, senhaCriptografada])
        const [usuarioCriado] = await db.query(
            `select ${COLUNAS_PUBLICAS} from usuarios where id = ?`, [resultado.insertId])

        return res.status(201).json(usuarioCriado[0])

    } catch (error) {
        // Duas requisições simultâneas com o mesmo e-mail passam pela checagem acima,
        // mas o índice UNIQUE do banco barra a segunda.
        if (error.code === "ER_DUP_ENTRY") {
            return res.status(409).json({
                mensagem: "Este e-mail já está cadastrado!"
            })
        }

        console.error(error)
        return res.status(500).json({
            erro: "Erro ao cadastrar o usuário"
        })
    }
})


// login do usuario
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

        const [usuarios] = await db.query(
            "select id, nome, email, senha, tipo, ativo from usuarios where email = ?",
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

        return res.json({
            usuario: {
                id: usuario.id,
                nome: usuario.nome,
                email: usuario.email,
                tipo: usuario.tipo,
                ativo: usuario.ativo
            },
            token
        })

    } catch (error) {
        console.error(error)
        return res.status(500).json({
            erro: "Erro ao fazer login"
        })
    }
})


// edição dos dados do usuario
router.put("/:id", autenticarToken, async (req, res) => {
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

        const campos = ["nome = ?", "email = ?"]
        const parametros = [nome, email]

        if (senha) {
            if (senha.length < 8) {
                return res.status(400).json({
                    erro: "A senha deve ter no mínimo 8 caracteres"
                })
            }

            campos.push("senha = ?")
            parametros.push(await bcrypt.hash(senha, 10))
        }

        if (corpo.telefone !== undefined) {
            const telefone = String(corpo.telefone ?? "").replace(/\D/g, "")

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
            const sexo = String(corpo.sexo ?? "").trim()

            if (sexo && !SEXOS_VALIDOS.includes(sexo)) {
                return res.status(400).json({
                    erro: "Opção de sexo inválida"
                })
            }

            campos.push("sexo = ?")
            parametros.push(sexo || null)
        }

        const [emailExistente] = await db.query(
            "select id from usuarios where email = ? and id <> ?",
            [email, id]
        )

        if (emailExistente.length > 0) {
            return res.status(409).json({
                erro: "Este e-mail já está em uso"
            })
        }

        const sql = `update usuarios set ${campos.join(", ")}, atualizado_em = CURRENT_TIMESTAMP where id = ?`
        parametros.push(id)

        const [resultadoUser] = await db.query(sql, parametros)

        if (resultadoUser.affectedRows === 0) {
            return res.status(404).json({
                erro: "Usuário não encontrado"
            })
        }

        const [usuarioEditado] = await db.query(
            `select ${COLUNAS_PUBLICAS} from usuarios where id = ?`,
            [id]
        )

        return res.json(usuarioEditado[0])

    } catch (error) {
        if (error.code === "ER_DUP_ENTRY") {
            return res.status(409).json({
                erro: "Este e-mail já está em uso"
            })
        }

        console.error(error)
        return res.status(500).json({
            erro: "Erro ao editar os dados do perfil"
        })
    }
})

export default router