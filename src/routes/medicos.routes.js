import express from "express"
import bcrypt from "bcryptjs"
import { randomUUID } from "node:crypto"
import { unlink, writeFile } from "node:fs/promises"
import path from "node:path"
import db from "../database.js"
import { pastaMedicos, uploadFotoMedico } from "../config/multer.js"
import { apenasAdmin } from "../middlewares/autorizacao.js"
import { autenticarToken } from "../middlewares/autenticacao.js"
import { gerarHorariosDoDia, listarProximasDisponibilidades } from "../services/disponibilidades.service.js"


const router = express.Router()

// médico + dados da conta (usuarios) + nome da especialidade; nunca devolve a senha
const SELECT_MEDICO = `
    select
        m.id,
        m.usuario_id,
        u.nome,
        u.email,
        u.telefone,
        u.cpf,
        m.foto_perfil,
        coalesce(m.foto_perfil, u.foto_perfil) as foto,
        u.ativo,
        m.crm,
        m.uf_crm,
        m.especialidade_id,
        e.nome as especialidade
    from medicos m
    inner join usuarios u on u.id = m.usuario_id
    left join especialidades e on e.id = m.especialidade_id
`


const assinaturaJpeg = Buffer.from("ffd8ff", "hex")
const assinaturaPng = Buffer.from("89504e470d0a1a0a", "hex")

function extensaoDaFoto({ buffer, mimetype }) {
    if ((mimetype === "image/jpeg" || mimetype === "image/jpg") &&
        buffer.subarray(0, 3).equals(assinaturaJpeg)) return ".jpg"

    if (mimetype === "image/png" &&
        buffer.subarray(0, 8).equals(assinaturaPng)) return ".png"

    if (mimetype === "image/webp" &&
        buffer.toString("ascii", 0, 4) === "RIFF" &&
        buffer.toString("ascii", 8, 12) === "WEBP") return ".webp"

    return null
}

const receberArquivoFoto = uploadFotoMedico.single("foto_perfil")

function receberFoto(req, res, next) {
    receberArquivoFoto(req, res, (erro) => {
        if (erro) {
            const mensagem = erro.code === "LIMIT_FILE_SIZE"
                ? "A imagem deve ter no máximo 5 MB"
                : "Envie uma única imagem JPG, JPEG, PNG ou WEBP no campo foto_perfil"
            return res.status(400).json({ erro: mensagem })
        }

        if (req.file) {
            const extensao = extensaoDaFoto(req.file)
            if (!extensao) {
                return res.status(400).json({ erro: "O conteúdo da imagem deve corresponder ao formato JPG, JPEG, PNG ou WEBP" })
            }

            req.file.filename = `${randomUUID()}${extensao}`
        }

        next()
    })
}

function caminhoDaFoto(file) {
    return file ? `/uploads/medicos/${file.filename}` : null
}

async function confirmarAlteracoesMedico(conexao, file) {
    if (file) {
        const arquivo = path.join(pastaMedicos, file.filename)
        try {
            await writeFile(arquivo, file.buffer, { flag: "wx" })
        } catch (erro) {
            if (erro.code !== "EEXIST") {
                await unlink(arquivo).catch((erroLimpeza) => {
                    if (erroLimpeza.code !== "ENOENT") console.error(erroLimpeza)
                })
            }
            throw erro
        }
    }

    // Se a conexão cair durante o commit, o arquivo ainda pode estar referenciado.
    await conexao.commit()
}

// Busca o primeiro horário livre em até 14 dias, incluindo hoje.
const DIAS_BUSCA_HORARIO = 14

const buscarProximoHorario = async (medicoId) => {
    const hoje = new Date()

    for (let i = 0; i < DIAS_BUSCA_HORARIO; i++) {
        const d = new Date(hoje.getFullYear(), hoje.getMonth(), hoje.getDate() + i)

        const data = [
            d.getFullYear(),
            String(d.getMonth() + 1).padStart(2, "0"),
            String(d.getDate()).padStart(2, "0")
        ].join("-")

        const horarios = await gerarHorariosDoDia(medicoId, data)

        if (horarios.length > 0) {
            return { inicio: horarios[0].inicio, diasAte: i }
        }
    }

    return null
}


router.get("/", autenticarToken, apenasAdmin, async (req, res) => {
    try {
        const sql = `${SELECT_MEDICO} order by m.id desc`

        const [medicos] = await db.query(sql)

        return res.json(medicos)
    } catch (error) {
        console.error(error)
        return res.status(500).json({
            erro: "Erro ao listar os médicos cadastrados no sistema"
        })
    }
})


/* ---------- LISTAR MÉDICOS DE UMA ESPECIALIDADE (paciente) ---------- */
// só médicos ativos; não expõe cpf, e-mail nem telefone
router.get("/especialidade/:especialidadeId", autenticarToken, async (req, res) => {
    try {
        const especialidadeId = Number(req.params.especialidadeId)

        if (!Number.isInteger(especialidadeId) || especialidadeId <= 0) {
            return res.status(400).json({ erro: "Especialidade inválida" })
        }

        const [medicos] = await db.query(
            `SELECT
                m.id,
                u.nome,
                m.foto_perfil,
                COALESCE(m.foto_perfil, u.foto_perfil) AS foto,
                m.crm,
                m.uf_crm,
                m.especialidade_id,
                e.nome AS especialidade
             FROM medicos m
             INNER JOIN usuarios u ON u.id = m.usuario_id
             INNER JOIN especialidades e ON e.id = m.especialidade_id
             WHERE m.especialidade_id = ?
             AND u.ativo = TRUE
             AND e.ativo = TRUE
             ORDER BY u.nome ASC`,
            [especialidadeId]
        )

        const resposta = await Promise.all(
            medicos.map(async (medico) => {
                const proximo = await buscarProximoHorario(medico.id)

                return {
                    ...medico,
                    proximo_horario: proximo ? proximo.inicio : null,
                    dias_ate_consulta: proximo ? proximo.diasAte : null
                }
            })
        )

        return res.json(resposta)

    } catch (error) {
        console.error("Erro ao listar médicos da especialidade:", error)

        return res.status(500).json({
            erro: "Erro ao listar os médicos desta especialidade"
        })
    }
})


const periodosDisponiveis = ["todos", "hoje", "amanha", "semana"]

function inteiroPositivo(valor, maximo) {
    if (typeof valor !== "string" || !/^\d+$/.test(valor)) return null
    const numero = Number(valor)
    return Number.isSafeInteger(numero) && numero > 0 && numero <= maximo ? numero : null
}

router.get("/proximas-disponibilidades", autenticarToken, async (req, res) => {
    const {
        periodo = "todos",
        especialidade_id,
        medico_id,
        limite: limiteQuery = "20",
        pagina: paginaQuery = "1"
    } = req.query

    if (!periodosDisponiveis.includes(periodo)) {
        return res.status(400).json({ erro: "O período deve ser todos, hoje, amanha ou semana." })
    }

    const especialidadeId = especialidade_id === undefined ? undefined : inteiroPositivo(especialidade_id, 2147483647)
    const medicoId = medico_id === undefined ? undefined : inteiroPositivo(medico_id, 2147483647)
    if (especialidadeId === null || medicoId === null) {
        return res.status(400).json({ erro: "Informe IDs positivos para especialidade_id e medico_id." })
    }

    const limite = inteiroPositivo(limiteQuery, 100)
    const pagina = inteiroPositivo(paginaQuery, Number.MAX_SAFE_INTEGER / 100)
    if (limite === null || pagina === null) {
        return res.status(400).json({ erro: "Informe uma página inteira positiva e um limite entre 1 e 100." })
    }

    try {
        const resultado = await listarProximasDisponibilidades({ periodo, especialidadeId, medicoId, limite, pagina })
        return res.json(resultado)
    } catch (error) {
        console.error("Erro ao listar próximas disponibilidades:", error)
        return res.status(500).json({ erro: "Erro interno ao listar próximas disponibilidades." })
    }
})



/* ---------- GERAR HORÁRIOS DISPONÍVEIS ---------- */
router.get("/:id/horarios", autenticarToken, async (req, res) => {
    try {
        const medicoId = Number(req.params.id);
        const { data } = req.query;

        // 1. Validar o ID do médico
        if (!Number.isInteger(medicoId) || medicoId <= 0) {
            return res.status(400).json({
                erro: "ID do médico inválido."
            });
        }

        // 2. Validar a data recebida
        if (typeof data !== "string" ||
            !/^\d{4}-\d{2}-\d{2}$/.test(data)) {
            return res.status(400).json({
                erro: "Informe uma data válida no formato YYYY-MM-DD."
            });
        }

        const [ano, mes, dia] = data.split("-").map(Number);

        // Usamos UTC para calcular as datas sem deslocar
        // os horários locais armazenados no MySQL.
        const dataSelecionada = new Date(
            Date.UTC(ano, mes - 1, dia)
        );

        if (
            dataSelecionada.getUTCFullYear() !== ano ||
            dataSelecionada.getUTCMonth() !== mes - 1 ||
            dataSelecionada.getUTCDate() !== dia
        ) {
            return res.status(400).json({
                erro: "A data informada não existe."
            });
        }

        // 3. Verificar se o médico existe e está ativo
        const [medicos] = await db.query(
            `SELECT m.id, u.nome
             FROM medicos m
             INNER JOIN usuarios u ON u.id = m.usuario_id
             WHERE m.id = ?
             AND u.ativo = TRUE
             AND u.tipo = 'medico'`,
            [medicoId]
        );

        if (medicos.length === 0) {
            return res.status(404).json({
                erro: "Médico não encontrado ou inativo."
            });
        }

        // 4. Gerar os horários livres do dia
        const horarios = await gerarHorariosDoDia(medicoId, data);

        return res.status(200).json({
            medico_id: medicoId,
            nome_medico: medicos[0].nome,
            data,
            horarios_disponiveis: horarios
        });

    } catch (error) {
        console.error("Erro ao gerar horários disponíveis:", error);

        return res.status(500).json({
            erro: "Erro interno ao gerar horários disponíveis."
        });
    }
});


router.get("/:id", autenticarToken, apenasAdmin, async (req, res) => {
    try {
        const { id } = req.params
        const sql = `${SELECT_MEDICO} where m.id = ?`

        const [resultado] = await db.query(sql, [id])

        if (resultado.length === 0) {
            return res.status(404).json({
                erro: " Médico não cadastrado no sistema"
            })
        }

        return res.json(resultado[0])


    } catch (error) {
        console.error(error)
        return res.status(500).json({
            erro: "Erro ao buscar esse médico"
        })
    }
})






router.post("/", autenticarToken, apenasAdmin, receberFoto, async (req, res) => {
    let conexao;

    try {
        const {
            nome,
            cpf,
            telefone,
            email,
            crm,
            uf_crm,
            especialidade_id,
            senha
        } = req.body ?? {};

        // 1. Validar os campos recebidos
        if (
            ![nome, cpf, telefone, email, crm, uf_crm].every(
                (valor) => typeof valor === "string" && valor.trim()
            ) ||
            !especialidade_id ||
            typeof senha !== "string" ||
            !senha
        ) {
            return res.status(400).json({
                erro: "Preencha todos os campos do cadastro"
            });
        }

        if (senha.length < 8) {
            return res.status(400).json({
                erro: "A senha deve possuir pelo menos 8 caracteres"
            });
        }

        const emailFormatado = email.trim().toLowerCase();
        const ufFormatada = uf_crm.trim().toUpperCase();
        const crmFormatado = crm.trim();
        const cpfFormatado = cpf.trim();
        const telefoneFormatado = telefone.trim();
        const especialidadeId = Number(especialidade_id);
        const fotoPerfil = caminhoDaFoto(req.file);

        if (!Number.isInteger(especialidadeId) || especialidadeId <= 0) {
            return res.status(400).json({
                erro: "Especialidade inválida"
            });
        }

        if (!/^[A-Z]{2}$/.test(ufFormatada)) {
            return res.status(400).json({
                erro: "Informe uma UF válida com duas letras"
            });
        }

        // 2. Criptografar a senha
        const senhaHash = await bcrypt.hash(senha, 10);

        // 3. Iniciar a conexão e a transação
        conexao = await db.getConnection();

        await conexao.beginTransaction();

        // 4. Verificar se a especialidade existe e está ativa
        const [especialidadesEncontradas] = await conexao.execute(
            `SELECT id
             FROM especialidades
             WHERE id = ? AND ativo = TRUE`,
            [especialidadeId]
        );

        if (especialidadesEncontradas.length === 0) {
            await conexao.rollback();

            return res.status(400).json({
                erro: "Especialidade não encontrada ou inativa"
            });
        }

        // 5. Criar a conta na tabela usuarios
        const [resultadoUsuario] = await conexao.execute(
            `INSERT INTO usuarios
                (nome, email, senha, telefone, cpf, tipo, ativo)
             VALUES (?, ?, ?, ?, ?, 'medico', TRUE)`,
            [
                nome.trim(),
                emailFormatado,
                senhaHash,
                telefoneFormatado,
                cpfFormatado
            ]
        );

        // ID do usuário recém-criado
        const usuarioId = resultadoUsuario.insertId;

        // 6. Criar o registro profissional na tabela medicos
        const [resultadoMedico] = await conexao.execute(
            `INSERT INTO medicos
                (usuario_id, crm, uf_crm, especialidade_id, foto_perfil)
             VALUES (?, ?, ?, ?, ?)`,
            [
                usuarioId,
                crmFormatado,
                ufFormatada,
                especialidadeId,
                fotoPerfil
            ]
        );

        // 7. Confirmar as duas operações
        await confirmarAlteracoesMedico(conexao, req.file);

        return res.status(201).json({
            mensagem: "Médico cadastrado com sucesso!",
            medico: {
                id: resultadoMedico.insertId,
                usuario_id: usuarioId,
                nome: nome.trim(),
                email: emailFormatado,
                crm: crmFormatado,
                uf_crm: ufFormatada,
                especialidade_id: especialidadeId,
                foto_perfil: fotoPerfil,
                foto: fotoPerfil
            }
        });

    } catch (error) {
        // Desfazer as operações se alguma delas falhar
        if (conexao) {
            await conexao.rollback().catch((erro) => console.error("Erro no rollback:", erro));
        }

        console.error("Erro ao cadastrar médico:", error);

        // Tratar duplicidades de campos UNIQUE
        if (error.code === "ER_DUP_ENTRY") {
            return res.status(409).json({
                erro: "Já existe um usuário com esse e-mail, CPF ou telefone, ou um médico com esse CRM e UF."
            });
        }

        return res.status(500).json({
            erro: "Erro ao cadastrar médico no sistema"
        });

    } finally {
        if (conexao) {
            conexao.release();
        }
    }
});



/* ---------- EDITAR MÉDICO ---------- */
router.put("/:id", autenticarToken, apenasAdmin, receberFoto, async (req, res) => {
    let conexao;

    try {
        const id = Number(req.params.id);

        const {
            nome,
            email,
            telefone,
            cpf,
            crm,
            uf_crm,
            especialidade_id,
            senha
        } = req.body ?? {};

        // 1. Validar o ID do médico
        if (!Number.isInteger(id) || id <= 0) {
            return res.status(400).json({
                erro: "ID do médico inválido"
            });
        }

        // 2. Validar os campos obrigatórios
        if (
            ![nome, email, telefone, cpf, crm, uf_crm].every(
                (valor) => typeof valor === "string" && valor.trim()
            ) ||
            especialidade_id === undefined ||
            especialidade_id === null ||
            especialidade_id === ""
        ) {
            return res.status(400).json({
                erro: "Preencha todos os campos obrigatórios"
            });
        }

        // 3. Padronizar os dados recebidos
        const nomeFormatado = nome.trim();
        const emailFormatado = email.trim().toLowerCase();
        const telefoneFormatado = telefone.trim();
        const cpfFormatado = cpf.trim();
        const crmFormatado = crm.trim();
        const ufFormatada = uf_crm.trim().toUpperCase();
        const especialidadeId = Number(especialidade_id);

        // 4. Validar o e-mail
        const emailValido =
            /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailFormatado);

        if (!emailValido) {
            return res.status(400).json({
                erro: "Informe um e-mail válido"
            });
        }

        // 5. Validar a UF do CRM
        if (!/^[A-Z]{2}$/.test(ufFormatada)) {
            return res.status(400).json({
                erro: "Informe uma UF válida com duas letras"
            });
        }

        // 6. Validar a especialidade
        if (
            !Number.isInteger(especialidadeId) ||
            especialidadeId <= 0
        ) {
            return res.status(400).json({
                erro: "Especialidade inválida"
            });
        }

        // 7. Validar a senha somente se ela for informada
        if (
            senha !== undefined &&
            (typeof senha !== "string" || senha.length < 8)
        ) {
            return res.status(400).json({
                erro: "A nova senha deve possuir pelo menos 8 caracteres"
            });
        }

        // 8. Obter conexão e iniciar transação
        conexao = await db.getConnection();
        await conexao.beginTransaction();

        // 9. Verificar se o médico existe e obter o usuario_id
        const [medicosEncontrados] = await conexao.execute(
            `SELECT id, usuario_id
             FROM medicos
             WHERE id = ?`,
            [id]
        );

        if (medicosEncontrados.length === 0) {
            await conexao.rollback();

            return res.status(404).json({
                erro: "Médico não cadastrado no sistema"
            });
        }

        const usuarioId = medicosEncontrados[0].usuario_id;

        // 10. Verificar se a especialidade existe e está ativa
        const [especialidadesEncontradas] = await conexao.execute(
            `SELECT id
             FROM especialidades
             WHERE id = ? AND ativo = TRUE`,
            [especialidadeId]
        );

        if (especialidadesEncontradas.length === 0) {
            await conexao.rollback();

            return res.status(400).json({
                erro: "Especialidade não encontrada ou inativa"
            });
        }

        // 11. Atualizar os dados pessoais do usuário
        await conexao.execute(
            `UPDATE usuarios
             SET nome = ?,
                 email = ?,
                 telefone = ?,
                 cpf = ?
             WHERE id = ? AND tipo = 'medico'`,
            [
                nomeFormatado,
                emailFormatado,
                telefoneFormatado,
                cpfFormatado,
                usuarioId
            ]
        );

        // 12. Atualizar os dados profissionais do médico
        await conexao.execute(
            `UPDATE medicos
             SET crm = ?,
                 uf_crm = ?,
                 especialidade_id = ?,
                 foto_perfil = COALESCE(?, foto_perfil)
             WHERE id = ?`,
            [
                crmFormatado,
                ufFormatada,
                especialidadeId,
                caminhoDaFoto(req.file),
                id
            ]
        );

        // 13. Atualizar a senha somente se uma nova foi informada
        if (senha !== undefined && senha !== "") {
            const senhaHash = await bcrypt.hash(senha, 10);

            await conexao.execute(
                `UPDATE usuarios
                 SET senha = ?
                 WHERE id = ? AND tipo = 'medico'`,
                [senhaHash, usuarioId]
            );
        }

        // 14. Buscar os dados atualizados sem retornar a senha
        const [resultado] = await conexao.execute(
            `${SELECT_MEDICO} WHERE m.id = ?`,
            [id]
        );

        // 15. Confirmar todas as alterações
        await confirmarAlteracoesMedico(conexao, req.file);

        return res.status(200).json({
            mensagem: "Médico atualizado com sucesso!",
            medico: resultado[0]
        });

    } catch (error) {
        // Desfazer alterações caso alguma operação falhe
        if (conexao) {
            await conexao.rollback().catch((erro) => console.error("Erro no rollback:", erro));
        }

        console.error("Erro ao editar médico:", error);

        // Tratar campos UNIQUE duplicados
        if (error.code === "ER_DUP_ENTRY") {
            return res.status(409).json({
                erro: "Já existe um usuário com esse e-mail, CPF ou telefone, ou um médico com esse CRM e UF."
            });
        }

        return res.status(500).json({
            erro: "Erro ao atualizar os dados do médico"
        });

    } finally {
        if (conexao) {
            conexao.release();
        }
    }
});




/* ---------- ATIVAR / DESATIVAR MÉDICO ---------- */
// Altera apenas usuarios.ativo (soft delete): o histórico de consultas é preservado
router.patch("/:id/status", autenticarToken, apenasAdmin, async (req, res) => {
    try {
        const id = Number(req.params.id)
        const { ativo } = req.body

        if (!Number.isInteger(id) || id <= 0) {
            return res.status(400).json({
                erro: "ID do médico inválido"
            })
        }

        if (typeof ativo !== "boolean") {
            return res.status(400).json({
                erro: "Informe o campo ativo como true ou false"
            })
        }

        const [medicosEncontrados] = await db.query(
            `SELECT usuario_id FROM medicos WHERE id = ?`,
            [id]
        )

        if (medicosEncontrados.length === 0) {
            return res.status(404).json({
                erro: "Médico não cadastrado no sistema"
            })
        }

        const usuarioId = medicosEncontrados[0].usuario_id

        await db.query(
            `UPDATE usuarios
             SET ativo = ?
             WHERE id = ? AND tipo = 'medico'`,
            [ativo, usuarioId]
        )

        const [resultado] = await db.query(
            `${SELECT_MEDICO} WHERE m.id = ?`,
            [id]
        )

        return res.json({
            mensagem: ativo
                ? "Médico ativado com sucesso!"
                : "Médico desativado com sucesso!",
            medico: resultado[0]
        })

    } catch (error) {
        console.error("Erro ao alterar status do médico:", error)
        return res.status(500).json({
            erro: "Erro ao alterar a situação do médico"
        })
    }
})



export default router
