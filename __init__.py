from pathlib import Path

from aiohttp import web
from server import PromptServer

CSV_DIR = Path(__file__).parent / "csv"


@PromptServer.instance.routes.get("/ComfyUI-PromptWithTags/csv/{name:[01345]|aliases|implications}")
async def get_csv(request):
    path = CSV_DIR / f"{request.match_info['name']}.csv"
    if not path.is_file():
        return web.Response(status=404)
    return web.FileResponse(path, headers={"Cache-Control": "no-cache"})


class PromptWithTags:
    CATEGORY = "LarianYana"
    RETURN_TYPES = ("STRING", "STRING")
    RETURN_NAMES = ("positive", "negative")
    FUNCTION = "run"

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"prompt": ("PROMPT_WITH_TAGS", {})}}

    def run(self, prompt):
        return (prompt["positive"], prompt["negative"])


NODE_CLASS_MAPPINGS = {"PromptWithTags": PromptWithTags}
NODE_DISPLAY_NAME_MAPPINGS = {"PromptWithTags": "PromptWithTags"}
WEB_DIRECTORY = "./web"