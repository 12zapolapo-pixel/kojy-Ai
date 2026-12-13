"""
Group helper: a Telegram bot for your group or channel chat.

  /start, /help      what the bot does
  /menu              buttons: Rules, Links, About
  /rules             the group's rules (admins: /setrules <text>)
  /warn              admins, replying to a message: warn its author (3 warnings = ban)
  /warnings          how many warnings someone has (reply to them, or yourself)
  /ban, /unban       admins, replying to a message
  new members get a welcome; links from non-admins are removed

Needs TELEGRAM_TOKEN (from @BotFather). Add the bot to your group and make
it an admin (delete messages, ban users) for moderation to work.
"""
import json
import logging
import os
import re
from pathlib import Path

from telegram import InlineKeyboardButton, InlineKeyboardMarkup, Update
from telegram.constants import ChatMemberStatus, ChatType
from telegram.ext import Application, CallbackQueryHandler, CommandHandler, ContextTypes, MessageHandler, filters

logging.basicConfig(format="%(asctime)s %(levelname)s %(name)s: %(message)s", level=logging.INFO)
logging.getLogger("httpx").setLevel(logging.WARNING)

DATA = Path("data/group.json")
MAX_WARNINGS = 3
LINK = re.compile(r"(https?://|t\.me/|www\.)", re.I)


def load() -> dict:
    try:
        return json.loads(DATA.read_text())
    except (OSError, ValueError):
        return {"rules": "Be kind. No spam. No links without asking an admin.", "warnings": {}}


def save(data: dict) -> None:
    DATA.parent.mkdir(exist_ok=True)
    DATA.write_text(json.dumps(data, indent=2))


async def is_admin(update: Update, context: ContextTypes.DEFAULT_TYPE) -> bool:
    chat = update.effective_chat
    if chat is None or chat.type == ChatType.PRIVATE:
        return True
    member = await context.bot.get_chat_member(chat.id, update.effective_user.id)
    return member.status in (ChatMemberStatus.ADMINISTRATOR, ChatMemberStatus.OWNER)


async def start(update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
    await update.effective_message.reply_text(
        "👋 I help run this group: rules, a menu, warnings and bans for admins, and I welcome new members.\n"
        "Commands: /menu /rules /warnings — admins: /warn /ban /unban /setrules (reply to someone's message)."
    )


async def menu(update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
    keyboard = InlineKeyboardMarkup([
        [InlineKeyboardButton("📜 Rules", callback_data="menu:rules"), InlineKeyboardButton("🔗 Links", callback_data="menu:links")],
        [InlineKeyboardButton("ℹ️ About", callback_data="menu:about")],
    ])
    await update.effective_message.reply_text("What would you like?", reply_markup=keyboard)


async def on_menu(update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
    query = update.callback_query
    await query.answer()
    choice = query.data.split(":", 1)[1]
    text = {
        "rules": "📜 Rules:\n" + load()["rules"],
        "links": "🔗 Ask an admin to add the group's links here (edit LINKS in main.py).",
        "about": "ℹ️ A group helper bot made with KojyAI.",
    }.get(choice, "Unknown choice.")
    await query.edit_message_text(text)


async def rules(update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
    await update.effective_message.reply_text("📜 Rules:\n" + load()["rules"])


async def setrules(update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
    if not await is_admin(update, context):
        await update.effective_message.reply_text("Only admins can change the rules.")
        return
    text = " ".join(context.args).strip()
    if not text:
        await update.effective_message.reply_text("Usage: /setrules <the rules>")
        return
    data = load()
    data["rules"] = text[:3000]
    save(data)
    await update.effective_message.reply_text("✅ Rules updated.")


def target_of(update: Update):
    reply = update.effective_message.reply_to_message
    return reply.from_user if reply else None


async def warn(update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
    if not await is_admin(update, context):
        await update.effective_message.reply_text("Only admins can warn.")
        return
    target = target_of(update)
    if target is None:
        await update.effective_message.reply_text("Reply to the message of the person to warn: /warn <reason>")
        return
    data = load()
    key = str(target.id)
    data["warnings"][key] = data["warnings"].get(key, 0) + 1
    count = data["warnings"][key]
    save(data)
    reason = " ".join(context.args) or "no reason given"
    if count >= MAX_WARNINGS:
        await context.bot.ban_chat_member(update.effective_chat.id, target.id)
        await update.effective_message.reply_text(f"🚫 {target.first_name} reached {MAX_WARNINGS} warnings and was banned.")
    else:
        await update.effective_message.reply_text(f"⚠️ {target.first_name} warned ({count}/{MAX_WARNINGS}): {reason}")


async def warnings(update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
    target = target_of(update) or update.effective_user
    count = load()["warnings"].get(str(target.id), 0)
    await update.effective_message.reply_text(f"{target.first_name} has {count}/{MAX_WARNINGS} warnings.")


async def ban(update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
    if not await is_admin(update, context):
        await update.effective_message.reply_text("Only admins can ban.")
        return
    target = target_of(update)
    if target is None:
        await update.effective_message.reply_text("Reply to the message of the person to ban.")
        return
    await context.bot.ban_chat_member(update.effective_chat.id, target.id)
    await update.effective_message.reply_text(f"🚫 {target.first_name} was banned.")


async def unban(update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
    if not await is_admin(update, context):
        await update.effective_message.reply_text("Only admins can unban.")
        return
    target = target_of(update)
    if target is None:
        await update.effective_message.reply_text("Reply to a message of the person to unban.")
        return
    await context.bot.unban_chat_member(update.effective_chat.id, target.id, only_if_banned=True)
    data = load()
    data["warnings"].pop(str(target.id), None)
    save(data)
    await update.effective_message.reply_text(f"✅ {target.first_name} can join again.")


async def welcome(update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
    for member in update.effective_message.new_chat_members:
        if not member.is_bot:
            await update.effective_message.reply_text(f"👋 Welcome, {member.first_name}! Please read the /rules.")


async def no_links(update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
    message = update.effective_message
    if message.chat.type == ChatType.PRIVATE or not LINK.search(message.text or ""):
        return
    if await is_admin(update, context):
        return
    await message.delete()
    await context.bot.send_message(message.chat.id, f"🔗 {message.from_user.first_name}, links need an admin's OK.")


def main() -> None:
    token = os.environ.get("TELEGRAM_TOKEN")
    if not token:
        raise SystemExit("Set TELEGRAM_TOKEN in Secrets (get one from @BotFather).")
    app = Application.builder().token(token).build()
    app.add_handler(CommandHandler(["start", "help"], start))
    app.add_handler(CommandHandler("menu", menu))
    app.add_handler(CallbackQueryHandler(on_menu, pattern=r"^menu:"))
    app.add_handler(CommandHandler("rules", rules))
    app.add_handler(CommandHandler("setrules", setrules))
    app.add_handler(CommandHandler("warn", warn))
    app.add_handler(CommandHandler("warnings", warnings))
    app.add_handler(CommandHandler("ban", ban))
    app.add_handler(CommandHandler("unban", unban))
    app.add_handler(MessageHandler(filters.StatusUpdate.NEW_CHAT_MEMBERS, welcome))
    app.add_handler(MessageHandler(filters.TEXT & ~filters.COMMAND, no_links))
    app.run_polling(allowed_updates=Update.ALL_TYPES)


if __name__ == "__main__":
    main()
